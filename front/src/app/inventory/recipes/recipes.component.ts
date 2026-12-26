/**
 * Recipes / Bill of Materials Component (Phase 5)
 *
 * Links menu products to inventory ingredients with compatible unit validation,
 * wastage percentages, live theoretical food cost, and margin calculation.
 */

import { ChangeDetectionStrategy, Component, OnInit, computed, inject, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { RouterModule } from '@angular/router';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { forkJoin } from 'rxjs';
import { ApiErrorMessageService } from '../../services/api-error-message.service';
import { ApiService, Product } from '../../services/api.service';
import { StaffToastService } from '../../services/staff-toast.service';
import { SidebarComponent } from '../../shared/sidebar.component';
import { InventoryService } from '../inventory.service';
import {
  InventoryItem,
  ProductCost,
  ProductRecipeItemCreate,
  UnitOfMeasure,
  inventoryUnitKey,
} from '../inventory.types';

interface EditableRecipeLine {
  inventory_item_id: number | null;
  quantity_required: number;
  unit: UnitOfMeasure;
  waste_percentage: number;
  notes: string;
}

const UNIT_DIMENSION: Record<UnitOfMeasure, 'count' | 'weight' | 'volume'> = {
  piece: 'count',
  gram: 'weight',
  kilogram: 'weight',
  ounce: 'weight',
  pound: 'weight',
  milliliter: 'volume',
  centiliter: 'volume',
  liter: 'volume',
  fluid_ounce: 'volume',
  cup: 'volume',
  gallon: 'volume',
};

const ALL_UNITS: UnitOfMeasure[] = [
  'piece',
  'gram',
  'kilogram',
  'ounce',
  'pound',
  'milliliter',
  'centiliter',
  'liter',
  'fluid_ounce',
  'cup',
  'gallon',
];

@Component({
  selector: 'app-inventory-recipes',
  standalone: true,
  imports: [CommonModule, FormsModule, RouterModule, SidebarComponent, TranslatePipe],
  template: `
    <app-sidebar>
      <div class="page-header">
        <div>
          <h1 data-testid="recipes-page-title">{{ 'INVENTORY.RECIPES.TITLE' | translate }}</h1>
          <p class="subtitle">{{ 'INVENTORY.RECIPES.SUBTITLE' | translate }}</p>
        </div>
        <a routerLink="/inventory/items" class="btn btn-secondary">
          {{ 'INVENTORY.ITEMS.TITLE' | translate }}
        </a>
      </div>

      @if (error()) {
        <div class="error-banner" role="alert" data-testid="recipes-error">{{ error() }}</div>
      }

      <div class="recipes-layout">
        <section class="products-column card" aria-label="Menu products">
          <div class="column-header">
            <input
              type="search"
              class="search-input"
              [(ngModel)]="searchQuery"
              (input)="searchSignal.set(searchQuery)"
              [placeholder]="'INVENTORY.RECIPES.SEARCH_PRODUCTS' | translate"
              data-testid="recipes-product-search"
            />
          </div>

          @if (loadingCatalog()) {
            <p class="muted">{{ 'COMMON.LOADING' | translate }}</p>
          } @else if (filteredProducts().length === 0) {
            <p class="muted" data-testid="recipes-no-products">{{ 'INVENTORY.RECIPES.NO_PRODUCTS' | translate }}</p>
          } @else {
            <ul class="product-list" data-testid="recipes-product-list">
              @for (p of filteredProducts(); track p.id) {
                <li>
                  <button
                    type="button"
                    class="product-row"
                    [class.active]="selectedProduct()?.id === p.id"
                    (click)="selectProduct(p)"
                    [attr.data-testid]="'recipe-product-' + p.id"
                  >
                    <span class="product-name">{{ p.name }}</span>
                    <span class="product-meta">
                      {{ p.category }} · {{ formatCurrency(p.price_cents) }}
                    </span>
                  </button>
                </li>
              }
            </ul>
          }
        </section>

        <section class="editor-column card" data-testid="recipes-editor">
          @if (!selectedProduct()) {
            <div class="empty-editor">
              <h2>{{ 'INVENTORY.RECIPES.SELECT_PRODUCT_TITLE' | translate }}</h2>
              <p class="muted">{{ 'INVENTORY.RECIPES.SELECT_PRODUCT_HINT' | translate }}</p>
            </div>
          } @else {
            <div class="editor-header">
              <div>
                <h2 data-testid="recipes-selected-name">{{ selectedProduct()!.name }}</h2>
                <p class="muted">
                  {{ 'INVENTORY.RECIPES.SELL_PRICE' | translate }}:
                  <strong>{{ formatCurrency(selectedProduct()!.price_cents) }}</strong>
                  @if (costSummary(); as cost) {
                    · {{ 'INVENTORY.RECIPES.RECIPE_COST' | translate }}:
                    <strong data-testid="recipes-total-cost">{{ formatCurrency(cost.total_cost_cents) }}</strong>
                    · {{ 'INVENTORY.RECIPES.MARGIN' | translate }}:
                    <strong data-testid="recipes-margin">{{ marginPercent() }}%</strong>
                  }
                </p>
              </div>
              <div class="editor-actions">
                <button
                  type="button"
                  class="btn btn-secondary btn-sm"
                  (click)="addLine()"
                  [disabled]="ingredients().length === 0"
                  data-testid="recipes-add-line"
                >
                  + {{ 'INVENTORY.RECIPES.ADD_INGREDIENT' | translate }}
                </button>
                <button
                  type="button"
                  class="btn btn-primary btn-sm"
                  (click)="saveRecipe()"
                  [disabled]="saving() || loadingRecipe()"
                  data-testid="recipes-save-btn"
                >
                  {{ saving() ? ('INVENTORY.COMMON.SAVING' | translate) : ('INVENTORY.COMMON.SAVE' | translate) }}
                </button>
              </div>
            </div>

            @if (ingredients().length === 0) {
              <p class="muted" data-testid="recipes-no-ingredients">
                {{ 'INVENTORY.RECIPES.NO_INGREDIENTS' | translate }}
              </p>
            }

            @if (loadingRecipe()) {
              <p class="muted">{{ 'COMMON.LOADING' | translate }}</p>
            } @else if (lines().length === 0) {
              <p class="muted" data-testid="recipes-empty-lines">
                {{ 'INVENTORY.RECIPES.EMPTY_RECIPE' | translate }}
              </p>
            } @else {
              <div class="lines-table-wrap">
                <table class="lines-table">
                  <thead>
                    <tr>
                      <th>{{ 'INVENTORY.RECIPES.INGREDIENT' | translate }}</th>
                      <th>{{ 'INVENTORY.ITEMS.QUANTITY' | translate }}</th>
                      <th>{{ 'INVENTORY.ITEMS.UNIT' | translate }}</th>
                      <th>{{ 'INVENTORY.RECIPES.WASTE_PCT' | translate }}</th>
                      <th>{{ 'INVENTORY.ITEMS.NOTES' | translate }}</th>
                      <th></th>
                    </tr>
                  </thead>
                  <tbody>
                    @for (line of lines(); track $index; let idx = $index) {
                      <tr [attr.data-testid]="'recipe-line-' + idx">
                        <td>
                          <select
                            class="form-control"
                            [ngModel]="line.inventory_item_id"
                            (ngModelChange)="onIngredientChanged(idx, $event)"
                            [attr.data-testid]="'recipe-ingredient-select-' + idx"
                          >
                            <option [ngValue]="null" disabled>
                              {{ 'INVENTORY.ITEMS.NONE_SELECTED' | translate }}
                            </option>
                            @for (ing of ingredients(); track ing.id) {
                              <option [ngValue]="ing.id">
                                {{ ing.name }} ({{ unitKey(ing.unit) | translate }})
                              </option>
                            }
                          </select>
                        </td>
                        <td>
                          <input
                            type="number"
                            class="form-control qty-input"
                            min="0.0001"
                            step="0.01"
                            [(ngModel)]="line.quantity_required"
                            [attr.data-testid]="'recipe-qty-input-' + idx"
                          />
                        </td>
                        <td>
                          <select
                            class="form-control"
                            [(ngModel)]="line.unit"
                            [attr.data-testid]="'recipe-unit-select-' + idx"
                          >
                            @for (u of compatibleUnitsFor(line.inventory_item_id); track u) {
                              <option [value]="u">{{ unitKey(u) | translate }}</option>
                            }
                          </select>
                        </td>
                        <td>
                          <input
                            type="number"
                            class="form-control waste-input"
                            min="0"
                            max="95"
                            step="0.5"
                            [(ngModel)]="line.waste_percentage"
                            [attr.data-testid]="'recipe-waste-input-' + idx"
                          />
                        </td>
                        <td>
                          <input
                            type="text"
                            class="form-control"
                            [(ngModel)]="line.notes"
                            [placeholder]="'INVENTORY.ITEMS.NOTES_PLACEHOLDER' | translate"
                          />
                        </td>
                        <td>
                          <button
                            type="button"
                            class="btn btn-danger btn-sm"
                            (click)="removeLine(idx)"
                            [attr.data-testid]="'recipe-remove-line-' + idx"
                          >
                            {{ 'COMMON.DELETE' | translate }}
                          </button>
                        </td>
                      </tr>
                    }
                  </tbody>
                </table>
              </div>
            }
          }
        </section>
      </div>
    </app-sidebar>
  `,
  changeDetection: ChangeDetectionStrategy.Eager,
  styles: [`
    .page-header {
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      gap: 1rem;
      margin-bottom: 1.25rem;
    }
    .page-header h1 { margin: 0 0 0.25rem; font-size: 1.5rem; }
    .subtitle, .muted { color: var(--color-text-muted, #6b7280); margin: 0; font-size: 0.9rem; }
    .error-banner {
      background: #fef2f2;
      color: #991b1b;
      border: 1px solid #fecaca;
      padding: 0.75rem 1rem;
      border-radius: 0.5rem;
      margin-bottom: 1rem;
    }
    .recipes-layout {
      display: grid;
      grid-template-columns: minmax(250px, 320px) minmax(0, 1fr);
      gap: 1rem;
      align-items: start;
    }
    .card {
      background: var(--color-surface, #fff);
      border: 1px solid var(--color-border, #e5e7eb);
      border-radius: 0.75rem;
      padding: 1rem;
    }
    .search-input {
      width: 100%;
      padding: 0.55rem 0.75rem;
      border: 1px solid var(--color-border, #d1d5db);
      border-radius: 0.5rem;
      margin-bottom: 0.75rem;
      box-sizing: border-box;
    }
    .product-list {
      list-style: none;
      margin: 0;
      padding: 0;
      max-height: 68vh;
      overflow-y: auto;
      display: flex;
      flex-direction: column;
      gap: 0.35rem;
    }
    .product-row {
      width: 100%;
      text-align: left;
      padding: 0.6rem 0.75rem;
      border: 1px solid var(--color-border, #e5e7eb);
      border-radius: 0.5rem;
      background: transparent;
      cursor: pointer;
      display: flex;
      flex-direction: column;
      gap: 0.15rem;
    }
    .product-row.active, .product-row:hover {
      border-color: var(--color-primary, #2563eb);
      background: var(--color-subtle, #eff6ff);
    }
    .product-name { font-weight: 600; color: var(--color-text, #111827); }
    .product-meta { font-size: 0.8rem; color: var(--color-text-muted, #6b7280); }
    .editor-header {
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      gap: 1rem;
      flex-wrap: wrap;
      margin-bottom: 1rem;
    }
    .editor-header h2 { margin: 0 0 0.25rem; font-size: 1.2rem; }
    .editor-actions { display: flex; gap: 0.5rem; }
    .lines-table-wrap { overflow-x: auto; }
    .lines-table { width: 100%; border-collapse: collapse; }
    .lines-table th, .lines-table td {
      padding: 0.5rem 0.4rem;
      border-bottom: 1px solid var(--color-border, #e5e7eb);
      text-align: left;
    }
    .form-control {
      width: 100%;
      padding: 0.45rem 0.55rem;
      border: 1px solid var(--color-border, #d1d5db);
      border-radius: 0.45rem;
      box-sizing: border-box;
    }
    .qty-input { min-width: 90px; }
    .waste-input { min-width: 75px; }
    .empty-editor { padding: 2rem 1rem; text-align: center; }
    @media (max-width: 900px) {
      .recipes-layout { grid-template-columns: 1fr; }
    }
  `],
})
export class RecipesComponent implements OnInit {
  private readonly api = inject(ApiService);
  private readonly inventoryService = inject(InventoryService);
  private readonly toast = inject(StaffToastService);
  private readonly apiErr = inject(ApiErrorMessageService);
  private readonly translate = inject(TranslateService);

  products = signal<Product[]>([]);
  ingredients = signal<InventoryItem[]>([]);
  selectedProduct = signal<Product | null>(null);
  lines = signal<EditableRecipeLine[]>([]);
  costSummary = signal<ProductCost | null>(null);

  loadingCatalog = signal(true);
  loadingRecipe = signal(false);
  saving = signal(false);
  error = signal('');

  searchQuery = '';
  searchSignal = signal('');

  readonly unitKey = inventoryUnitKey;

  filteredProducts = computed(() => {
    const q = this.searchSignal().trim().toLowerCase();
    const list = this.products();
    if (!q) return list;
    return list.filter(
      (p) =>
        p.name.toLowerCase().includes(q) ||
        (p.category || '').toLowerCase().includes(q),
    );
  });

  marginPercent = computed(() => {
    const prod = this.selectedProduct();
    const cost = this.costSummary();
    if (!prod || !prod.price_cents || prod.price_cents <= 0 || !cost) return 0;
    const pct = ((prod.price_cents - cost.total_cost_cents) / prod.price_cents) * 100;
    return Math.round(pct * 10) / 10;
  });

  ngOnInit(): void {
    this.loadingCatalog.set(true);
    forkJoin({
      products: this.api.getProducts(),
      items: this.inventoryService.getItems({ activeOnly: true }),
    }).subscribe({
      next: ({ products, items }) => {
        this.products.set(products || []);
        this.ingredients.set(items || []);
        this.loadingCatalog.set(false);
        if ((products || []).length > 0 && !this.selectedProduct()) {
          this.selectProduct(products[0]);
        }
      },
      error: (err) => {
        this.error.set(this.apiErr.fromHttpError(err, 'INVENTORY.RECIPES.LOAD_FAIL'));
        this.loadingCatalog.set(false);
      },
    });
  }

  selectProduct(product: Product): void {
    if (!product.id) return;
    this.selectedProduct.set(product);
    this.loadingRecipe.set(true);
    this.error.set('');
    forkJoin({
      recipe: this.inventoryService.getProductRecipe(product.id),
      cost: this.inventoryService.getProductCost(product.id),
    }).subscribe({
      next: ({ recipe, cost }) => {
        this.lines.set(
          (recipe.items || []).map((ri) => ({
            inventory_item_id: ri.inventory_item_id,
            quantity_required: Number(ri.quantity_required),
            unit: ri.unit,
            waste_percentage: Number(ri.waste_percentage || 0),
            notes: ri.notes || '',
          })),
        );
        this.costSummary.set(cost);
        this.loadingRecipe.set(false);
      },
      error: (err) => {
        this.error.set(this.apiErr.fromHttpError(err, 'INVENTORY.RECIPES.LOAD_FAIL'));
        this.loadingRecipe.set(false);
      },
    });
  }

  compatibleUnitsFor(itemId: number | null): UnitOfMeasure[] {
    if (itemId == null) return ALL_UNITS;
    const ing = this.ingredients().find((i) => i.id === itemId);
    if (!ing) return ALL_UNITS;
    const dim = UNIT_DIMENSION[ing.unit as UnitOfMeasure];
    if (!dim) return ALL_UNITS;
    return ALL_UNITS.filter((u) => UNIT_DIMENSION[u] === dim);
  }

  onIngredientChanged(idx: number, itemId: number): void {
    const ing = this.ingredients().find((i) => i.id === itemId);
    this.lines.update((curr) =>
      curr.map((row, i) => {
        if (i !== idx) return row;
        const nextUnit = (ing?.unit as UnitOfMeasure) || row.unit;
        return { ...row, inventory_item_id: itemId, unit: nextUnit };
      }),
    );
  }

  addLine(): void {
    const firstIng = this.ingredients()[0];
    this.lines.update((curr) => [
      ...curr,
      {
        inventory_item_id: firstIng?.id ?? null,
        quantity_required: 1,
        unit: (firstIng?.unit as UnitOfMeasure) || 'piece',
        waste_percentage: 0,
        notes: '',
      },
    ]);
  }

  removeLine(idx: number): void {
    this.lines.update((curr) => curr.filter((_, i) => i !== idx));
  }

  saveRecipe(): void {
    const prod = this.selectedProduct();
    if (!prod?.id || this.saving()) return;

    const payloadItems: ProductRecipeItemCreate[] = [];
    for (const line of this.lines()) {
      if (line.inventory_item_id == null) {
        this.error.set(this.translate.instant('INVENTORY.RECIPES.SELECT_INGREDIENT_ERR'));
        return;
      }
      if (!Number.isFinite(Number(line.quantity_required)) || Number(line.quantity_required) <= 0) {
        this.error.set(this.translate.instant('INVENTORY.RECIPES.POSITIVE_QTY_ERR'));
        return;
      }
      payloadItems.push({
        inventory_item_id: line.inventory_item_id,
        quantity_required: Number(line.quantity_required),
        unit: line.unit,
        waste_percentage: Number(line.waste_percentage || 0),
        notes: line.notes?.trim() || null,
      });
    }

    this.saving.set(true);
    this.error.set('');
    this.inventoryService.updateProductRecipe(prod.id, { items: payloadItems }).subscribe({
      next: () => {
        this.saving.set(false);
        this.toast.show(this.translate.instant('INVENTORY.RECIPES.SAVED_OK'), 'success');
        this.inventoryService.getProductCost(prod.id!).subscribe({
          next: (cost) => this.costSummary.set(cost),
        });
      },
      error: (err) => {
        this.saving.set(false);
        this.error.set(this.apiErr.fromHttpError(err, 'INVENTORY.RECIPES.SAVE_FAIL'));
      },
    });
  }

  formatCurrency(cents: number): string {
    return this.inventoryService.formatCurrency(cents);
  }
}
