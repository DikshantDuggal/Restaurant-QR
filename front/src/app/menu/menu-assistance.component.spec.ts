import { provideHttpClient } from '@angular/common/http';
import { HttpErrorResponse } from '@angular/common/http';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';
import { provideTranslateService, TranslateService } from '@ngx-translate/core';
import { of, throwError } from 'rxjs';
import {
  ApiService,
  GuestAssistanceRequest,
  Product,
} from '../services/api.service';
import { AudioService } from '../services/audio.service';
import { MenuComponent } from './menu.component';

describe('MenuComponent (search, filters & Call Waiter assistance)', () => {
  let fixture: ComponentFixture<MenuComponent>;
  let component: MenuComponent;
  let apiSpy: jasmine.SpyObj<ApiService>;
  let storedRequests: GuestAssistanceRequest[];

  const sampleProducts: Product[] = [
    {
      id: 1,
      name: 'Paneer Tikka',
      description: 'Smoked cottage cheese starter',
      ingredients: 'paneer, spices, vegetarian',
      category: 'Starters',
      price_cents: 1200,
      stock_alert_enabled: true,
      stock_qty: 5,
    },
    {
      id: 2,
      name: 'Dal Tadka',
      description: 'Tempered yellow lentils',
      ingredients: 'lentils, cumin, vegan',
      category: 'Main Course',
      price_cents: 1100,
      stock_alert_enabled: true,
      stock_qty: 0,
    },
    {
      id: 3,
      name: 'Mango Lassi',
      description: 'Chilled yogurt drink',
      ingredients: 'mango, yogurt, gluten-free',
      category: 'Beverages',
      price_cents: 450,
      stock_alert_enabled: false,
    },
  ];

  beforeEach(async () => {
    storedRequests = [];
    apiSpy = jasmine.createSpyObj<ApiService>('ApiService', [
      'getCurrentUser',
      'getMenu',
      'setTenantStripeKey',
      'getTableCart',
      'getCurrentOrder',
      'getOrderHistory',
      'listGuestAssistance',
      'createGuestAssistance',
      'cancelGuestAssistance',
      'createManualUpiIntent',
    ]);

    apiSpy.getCurrentUser.and.returnValue(null);
    apiSpy.getMenu.and.returnValue(
      of({
        products: sampleProducts,
        tenant_id: 1,
        tenant_name: 'Spice Kitchen',
        table_id: 10,
        table_name: 'Table 4',
        tenant_currency_code: 'INR',
        tenant_currency: '₹',
        tenant_upi_configured: true,
        tenant_upi_payee_name: 'Spice Kitchen',
        pin_required: false,
      }),
    );
    apiSpy.createManualUpiIntent.and.callFake((orderId, _tok, ref) =>
      of({
        order_id: orderId,
        provider: 'manual_upi',
        status: 'pending_verification',
        auto_confirmed: false,
        amount_cents: 1500,
        currency: 'INR',
        upi_vpa: 'spice@okicici',
        upi_payee_name: 'Spice Kitchen',
        upi_reference: ref || `POS-1-${orderId}`,
        upi_uri: 'upi://pay?pa=spice@okicici&pn=Spice+Kitchen&am=15.00&cu=INR',
        message: 'Scan QR or tap to open UPI app. Staff will verify payment in POS.',
      }),
    );
    apiSpy.getTableCart.and.returnValue(of({ shared: false, items: [] } as any));
    apiSpy.getCurrentOrder.and.returnValue(of({ order: null } as any));
    apiSpy.getOrderHistory.and.returnValue(of([]));
    apiSpy.listGuestAssistance.and.callFake(() => of({ requests: [...storedRequests] }));
    apiSpy.createGuestAssistance.and.callFake((_tok, body) => {
      const dup = storedRequests.find(
        (r) =>
          r.category === body.category &&
          (r.status === 'NEW' || r.status === 'ACKNOWLEDGED' || r.status === 'IN_PROGRESS'),
      );
      if (dup) {
        return throwError(
          () =>
            new HttpErrorResponse({
              status: 409,
              error: {
                detail: 'Duplicate active request',
                existing_request: dup,
              },
            }),
        );
      }
      const created: GuestAssistanceRequest = {
        id: 101 + storedRequests.length,
        table_id: 10,
        table_name: 'Table 4',
        category: body.category,
        status: 'NEW',
        message: body.message ?? null,
        assigned_waiter_name: 'Asha',
        can_cancel: true,
        is_mine: true,
      };
      storedRequests = [created, ...storedRequests];
      return of({ request: created });
    });
    apiSpy.cancelGuestAssistance.and.callFake((_tok, requestId) => {
      storedRequests = storedRequests.map((r) =>
        r.id === requestId ? { ...r, status: 'CANCELLED', can_cancel: false } : r,
      );
      const updated = storedRequests.find((r) => r.id === requestId)!;
      return of({ request: updated });
    });

    const audioMock = {
      playCustomerStatusChange: jasmine.createSpy('playCustomerStatusChange'),
      playCustomerOrderChange: jasmine.createSpy('playCustomerOrderChange'),
    };

    await TestBed.configureTestingModule({
      imports: [MenuComponent],
      providers: [
        provideHttpClient(),
        provideRouter([]),
        provideTranslateService({ fallbackLang: 'en' }),
        { provide: ApiService, useValue: apiSpy },
        { provide: AudioService, useValue: audioMock },
        {
          provide: ActivatedRoute,
          useValue: {
            snapshot: {
              params: { token: 'tbl-tok-1' },
              queryParams: {},
              queryParamMap: convertToParamMap({}),
            },
          },
        },
      ],
    }).compileComponents();

    const translate = TestBed.inject(TranslateService);
    translate.setFallbackLang('en');
    translate.use('en');

    fixture = TestBed.createComponent(MenuComponent);
    component = fixture.componentInstance;
    // Prevent real browser WebSocket opening against unconfigured port during spec
    spyOn<any>(component, 'connectWebSocket').and.stub();
    fixture.detectChanges();
  });

  it('filters menu items by search query, dietary tag, and stock availability', () => {
    expect(component.filteredProducts().length).toBe(3);

    component.onSearchQueryChange('lentils');
    expect(component.filteredProducts().map((p) => p.name)).toEqual(['Dal Tadka']);

    component.onSearchQueryChange('');
    component.setDietaryFilter('vegetarian');
    expect(component.filteredProducts().map((p) => p.name)).toEqual(['Paneer Tikka']);

    component.setDietaryFilter('vegetarian'); // toggles back to all
    component.toggleInStockOnly();
    expect(component.filteredProducts().map((p) => p.name)).toEqual([
      'Paneer Tikka',
      'Mango Lassi',
    ]);

    component.clearMenuFilters();
    expect(component.filteredProducts().length).toBe(3);
  });

  it('creates, prevents duplicate, and cancels guest assistance requests', () => {
    component.openAssistanceModal('water');
    component.assistanceMessage.set('Two glasses please');
    component.submitAssistanceRequest();

    expect(apiSpy.createGuestAssistance).toHaveBeenCalled();
    expect(component.activeAssistanceCount()).toBe(1);
    expect(component.assistanceRequests()[0].category).toBe('water');
    expect(component.assistanceNotice()).toBeTruthy();

    // Duplicate water request shows conflict message cleanly
    component.submitAssistanceRequest();
    expect(component.assistanceError()).toBe('MENU.ASSISTANCE_DUPLICATE');

    // Guest cancels own active request
    const req = component.assistanceRequests()[0];
    component.cancelAssistanceRequest(req);
    expect(apiSpy.cancelGuestAssistance).toHaveBeenCalledWith('tbl-tok-1', req.id, jasmine.any(String));
    expect(component.activeAssistanceCount()).toBe(0);
  });

  it('shows honest Manual UPI QR pending confirmation without auto-confirming', () => {
    component.startCheckout({
      id: 55,
      items: [],
      subtotal: 1500,
      discount: 0,
      total: 1500,
      status: 'preparing',
      createdAt: '2026-12-26T10:00:00Z',
    } as any);
    fixture.detectChanges();

    expect(component.tenantUpiConfigured()).toBeTrue();
    component.selectPayManualUpi('UTR-4455');
    fixture.detectChanges();

    expect(apiSpy.createManualUpiIntent).toHaveBeenCalledWith(55, 'tbl-tok-1', 'UTR-4455');
    expect(component.paymentOptionsStep()).toBe('upi_qr');
    expect(component.upiIntent()?.auto_confirmed).toBeFalse();
    expect(component.upiIntent()?.status).toBe('pending_verification');

    const root = fixture.nativeElement as HTMLElement;
    expect(root.querySelector('[data-testid="upi-qr-step"]')).toBeTruthy();
    expect(root.querySelector('[data-testid="upi-pending-badge"]')).toBeTruthy();
    const deepLink = root.querySelector('[data-testid="upi-deep-link"]') as HTMLAnchorElement | null;
    expect(deepLink).toBeTruthy();
    expect(deepLink?.getAttribute('href')).toContain('upi://pay?pa=spice@okicici');
  });

  it('uses accessible dark ink on default light page background when no custom background hex is set', () => {
    component.tenantPublicBackgroundColor.set(null);
    expect(component.pageOnBgColor()).toBe('#1C1917');
    expect(component.pageOnBgMutedColor()).toContain('28, 25, 23');

    component.tenantPublicBackgroundColor.set('#0B1F4D');
    expect(component.pageOnBgColor()).toBe('#ffffff');
    expect(component.pageOnBgMutedColor()).toContain('255, 255, 255');
  });
});
