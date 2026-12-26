import { provideHttpClient } from '@angular/common/http';
import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { provideTranslateService, TranslateService } from '@ngx-translate/core';
import { of } from 'rxjs';
import { ApiService, SalesReport } from '../services/api.service';
import { PermissionService } from '../services/permission.service';
import { ReportsComponent } from './reports.component';

describe('ReportsComponent (analytics, timezone, peak hours & inventory waste)', () => {
  let fixture: ComponentFixture<ReportsComponent>;
  let component: ReportsComponent;
  let apiSpy: jasmine.SpyObj<ApiService>;

  const sampleReport: SalesReport = {
    from_date: '2026-12-01',
    to_date: '2026-12-26',
    timezone: 'Asia/Kolkata',
    summary: {
      total_revenue_cents: 45000,
      total_cost_cents: 13000,
      total_profit_cents: 32000,
      total_tips_cents: 1200,
      total_tax_cents: 4050,
      total_discounts_cents: 500,
      voided_payments_cents: 700,
      cancelled_orders_cents: 4000,
      cancelled_orders_count: 1,
      total_orders: 9,
      average_revenue_per_order_cents: 5000,
      daily: [
        { date: '2026-12-26', revenue_cents: 45000, cost_cents: 13000, profit_cents: 32000, tips_cents: 1200, order_count: 9 },
      ],
      weekly: [
        { week: '2026-W52', revenue_cents: 45000, cost_cents: 13000, profit_cents: 32000, order_count: 9 },
      ],
      monthly: [
        { month: '2026-12', revenue_cents: 45000, cost_cents: 13000, profit_cents: 32000, order_count: 9 },
      ],
    },
    by_product: [
      { product_id: 1, product_name: 'Veg Biryani', category: 'Mains', quantity: 15, revenue_cents: 40000, cost_cents: 12000, profit_cents: 28000 },
      { product_id: 2, product_name: 'Masala Chai', category: 'Beverages', quantity: 5, revenue_cents: 5000, cost_cents: 1000, profit_cents: 4000 },
    ],
    least_selling: [
      { product_id: 2, product_name: 'Masala Chai', category: 'Beverages', quantity: 5, revenue_cents: 5000, cost_cents: 1000, profit_cents: 4000 },
    ],
    by_category: [
      { category: 'Mains', quantity: 15, revenue_cents: 40000 },
      { category: 'Beverages', quantity: 5, revenue_cents: 5000 },
    ],
    by_table: [{ table_name: 'Table 1', revenue_cents: 45000, order_count: 9 }],
    by_waiter: [{ waiter_name: 'Asha', revenue_cents: 45000, order_count: 9, tips_cents: 1200 }],
    peak_hours: [{ hour: 20, hour_label: '20:00', order_count: 6, revenue_cents: 31000 }],
    inventory: {
      consumption: [{ inventory_item_id: 11, name: 'Basmati Rice', unit: 'kg', quantity: 2.5, cost_cents: 500 }],
      waste: [{ inventory_item_id: 12, name: 'Fresh Cream', unit: 'l', quantity: 0.2, cost_cents: 120 }],
      total_consumption_cost_cents: 500,
      total_waste_cost_cents: 120,
    },
  };

  beforeEach(async () => {
    const userStub = {
      id: 1,
      email: 'owner@test.local',
      full_name: 'Owner',
      role: 'owner' as const,
      tenant_id: 1,
    };
    apiSpy = jasmine.createSpyObj<ApiService>(
      'ApiService',
      [
        'getCurrentUser',
        'getUsers',
        'getTenantSettings',
        'getSalesReports',
        'getReportsExport',
        'ensureTenantUiModulesLoaded',
        'getScheduleNotification',
        'listWebAuthnCredentials',
        'isUiModuleEnabled',
        'logout',
      ],
      {
        user$: of(userStub as any),
        workingPlanHasUpdates: signal(false),
        tenantDisplayName: signal('Spice Kitchen'),
        staffHomeMode: signal('dashboard' as const),
      },
    );
    apiSpy.getCurrentUser.and.returnValue(userStub as any);
    apiSpy.ensureTenantUiModulesLoaded.and.returnValue(of(undefined));
    apiSpy.getScheduleNotification.and.returnValue(of({ has_updates: false } as any));
    apiSpy.listWebAuthnCredentials.and.returnValue(of([]));
    apiSpy.isUiModuleEnabled.and.returnValue(true);
    apiSpy.getUsers.and.returnValue(of([]));
    apiSpy.getTenantSettings.and.returnValue(
      of({
        id: 1,
        name: 'Spice Kitchen',
        slug: 'spice-kitchen',
        currency: '₹',
        currency_code: 'INR',
        timezone: 'Asia/Kolkata',
      } as any),
    );
    apiSpy.getSalesReports.and.returnValue(of(sampleReport));
    apiSpy.getReportsExport.and.returnValue(of(new Blob(['csv'], { type: 'text/csv' })));

    await TestBed.configureTestingModule({
      imports: [ReportsComponent],
      providers: [
        provideHttpClient(),
        provideRouter([]),
        provideTranslateService({ fallbackLang: 'en' }),
        { provide: ApiService, useValue: apiSpy },
      ],
    }).compileComponents();

    const perm = TestBed.inject(PermissionService);
    spyOn(perm, 'hasPermission').and.returnValue(false);
    spyOn(perm, 'isAdmin').and.returnValue(false);

    const translate = TestBed.inject(TranslateService);
    translate.setFallbackLang('en');
    translate.use('en');

    fixture = TestBed.createComponent(ReportsComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('renders timezone, tax/discount/void/cancelled KPIs, weekly/monthly, peak hours, least selling and inventory sections', () => {
    const root = fixture.nativeElement as HTMLElement;
    expect(root.querySelector('[data-testid="reports-timezone"]')?.textContent).toContain('Asia/Kolkata');
    expect(root.querySelector('[data-testid="reports-summary-tax"]')).toBeTruthy();
    expect(root.querySelector('[data-testid="reports-summary-discounts"]')).toBeTruthy();
    expect(root.querySelector('[data-testid="reports-summary-voided"]')).toBeTruthy();
    expect(root.querySelector('[data-testid="reports-summary-cancelled"]')?.textContent).toContain('(1)');
    expect(root.querySelector('[data-testid="reports-weekly-trends"]')?.textContent).toContain('2026-W52');
    expect(root.querySelector('[data-testid="reports-monthly-trends"]')?.textContent).toContain('2026-12');
    expect(root.querySelector('[data-testid="reports-peak-hours"]')?.textContent).toContain('20:00');
    expect(root.querySelector('[data-testid="reports-least-selling"]')?.textContent).toContain('Masala Chai');
    expect(root.querySelector('[data-testid="reports-inventory-consumption"]')?.textContent).toContain('Basmati Rice');
    expect(root.querySelector('[data-testid="reports-inventory-waste"]')?.textContent).toContain('Fresh Cream');
  });

  it('triggers section-specific CSV exports', () => {
    component.exportCsvReport('peak_hours');
    expect(apiSpy.getReportsExport).toHaveBeenCalledWith(
      jasmine.any(String),
      jasmine.any(String),
      'csv',
      'peak_hours',
      jasmine.any(String),
    );
  });
});
