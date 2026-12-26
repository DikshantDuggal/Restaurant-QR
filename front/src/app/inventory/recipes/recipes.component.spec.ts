import { provideHttpClient } from '@angular/common/http';
import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { provideTranslateService } from '@ngx-translate/core';
import { of } from 'rxjs';
import { ApiService, Product } from '../../services/api.service';
import { InventoryService } from '../inventory.service';
import { InventoryItem, ProductCost, ProductRecipe } from '../inventory.types';
import { RecipesComponent } from './recipes.component';

describe('RecipesComponent (BOM & Food Cost)', () => {
  let fixture: ComponentFixture<RecipesComponent>;
  let component: RecipesComponent;
  let invSpy: jasmine.SpyObj<InventoryService>;

  const sampleProducts: Product[] = [
    {
      id: 10,
      name: 'Paneer Butter Masala',
      category: 'Main Course',
      price_cents: 1600,
    },
  ];

  const sampleIngredients: InventoryItem[] = [
    {
      id: 1,
      sku: 'PAN-1',
      name: 'Paneer',
      unit: 'kilogram',
      reorder_level: 1,
      reorder_quantity: 5,
      current_quantity: 5,
      average_cost_cents: 800,
      category: 'ingredients',
      is_active: true,
      is_low_stock: false,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    },
    {
      id: 2,
      sku: 'CRM-1',
      name: 'Cream',
      unit: 'liter',
      reorder_level: 1,
      reorder_quantity: 2,
      current_quantity: 2,
      average_cost_cents: 400,
      category: 'ingredients',
      is_active: true,
      is_low_stock: false,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    },
  ];

  const initialRecipe: ProductRecipe = {
    product_id: 10,
    product_name: 'Paneer Butter Masala',
    items: [
      {
        id: 50,
        inventory_item_id: 1,
        inventory_item_name: 'Paneer',
        quantity_required: 0.2,
        unit: 'kilogram',
        waste_percentage: 5,
        notes: 'Cubes',
      },
    ],
  };

  const initialCost: ProductCost = {
    product_id: 10,
    product_name: 'Paneer Butter Masala',
    ingredients: [
      {
        inventory_item_id: 1,
        name: 'Paneer',
        quantity: 0.2,
        unit: 'kilogram',
        waste_percentage: 5,
        cost_cents: 168,
      },
    ],
    total_cost_cents: 168,
    cost_per_unit_cents: 168,
  };

  beforeEach(async () => {
    const apiSpy = jasmine.createSpyObj<ApiService>(
      'ApiService',
      [
        'getProducts',
        'getCurrentUser',
        'ensureTenantUiModulesLoaded',
        'getScheduleNotification',
        'listWebAuthnCredentials',
        'isUiModuleEnabled',
        'logout',
      ],
      {
        user$: of({
          id: 1,
          email: 'owner@test.local',
          role: 'owner' as const,
          tenant_id: 1,
        }),
        workingPlanHasUpdates: signal(false),
        tenantDisplayName: signal('Bistro'),
        staffHomeMode: signal('dashboard' as const),
      },
    );
    apiSpy.getProducts.and.returnValue(of(sampleProducts));
    apiSpy.getCurrentUser.and.returnValue({
      id: 1,
      email: 'owner@test.local',
      role: 'owner',
      tenant_id: 1,
    });
    apiSpy.ensureTenantUiModulesLoaded.and.returnValue(of(undefined));
    apiSpy.getScheduleNotification.and.returnValue(of({ has_updates: false }));
    apiSpy.listWebAuthnCredentials.and.returnValue(of([]));
    apiSpy.isUiModuleEnabled.and.returnValue(true);
    apiSpy.logout.and.returnValue(of(undefined));

    invSpy = jasmine.createSpyObj<InventoryService>('InventoryService', [
      'getItems',
      'getProductRecipe',
      'updateProductRecipe',
      'getProductCost',
      'formatCurrency',
    ]);
    invSpy.getItems.and.returnValue(of(sampleIngredients));
    invSpy.getProductRecipe.and.returnValue(of(initialRecipe));
    invSpy.getProductCost.and.returnValue(of(initialCost));
    invSpy.updateProductRecipe.and.returnValue(
      of({ status: 'updated', product_id: 10, items_count: 2 }),
    );
    invSpy.formatCurrency.and.callFake((c: number) => `$${(c / 100).toFixed(2)}`);

    await TestBed.configureTestingModule({
      imports: [RecipesComponent],
      providers: [
        provideHttpClient(),
        provideRouter([]),
        provideTranslateService({ fallbackLang: 'en' }),
        { provide: ApiService, useValue: apiSpy },
        { provide: InventoryService, useValue: invSpy },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(RecipesComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('loads selected product recipe, filters compatible units, and saves recipe changes', () => {
    expect(component.selectedProduct()?.id).toBe(10);
    expect(component.lines().length).toBe(1);
    expect(component.marginPercent()).toBe(89.5);

    const weightUnits = component.compatibleUnitsFor(1);
    expect(weightUnits).toContain('gram');
    expect(weightUnits).not.toContain('milliliter');

    component.addLine();
    expect(component.lines().length).toBe(2);
    component.onIngredientChanged(1, 2);
    expect(component.lines()[1].unit).toBe('liter');

    component.saveRecipe();
    expect(invSpy.updateProductRecipe).toHaveBeenCalledWith(10, jasmine.objectContaining({
      items: jasmine.any(Array),
    }));
  });
});
