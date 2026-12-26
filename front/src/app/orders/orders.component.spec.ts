import { provideHttpClient } from '@angular/common/http';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';
import { provideTranslateService } from '@ngx-translate/core';
import { of, Subject } from 'rxjs';
import { ApiService, BillingCustomer, Order, User } from '../services/api.service';
import { AudioService } from '../services/audio.service';
import { ConnectivityService } from '../services/connectivity.service';
import { OfflineOrderQueueService } from '../services/offline-order-queue.service';
import { OrderInvoicePrintService } from '../services/order-invoice-print.service';
import { PermissionService } from '../services/permission.service';
import { PrintBridgeService } from '../services/print-bridge.service';
import { WaiterAlertService } from '../services/waiter-alert.service';
import { OrdersComponent } from './orders.component';

async function waitForGridButtons(
  fixture: ComponentFixture<OrdersComponent>,
  selector: string,
  timeoutMs = 3000,
): Promise<HTMLButtonElement> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    fixture.detectChanges();
    const el = fixture.nativeElement.querySelector(selector) as HTMLButtonElement | null;
    if (el && el.isConnected) {
      return el;
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`Timed out waiting for AG Grid button: ${selector}`);
}

/**
 * Simulates a real browser pointer click sequence (`pointerdown` -> `mousedown` -> `focus`
 * -> optional mid-interaction Angular change detection / row refresh -> `pointerup` -> `mouseup`
 * -> `click`), asserting the original button remains connected and unreplaced (`sameButton: true`).
 */
function performRealPointerClick(
  buttonBefore: HTMLButtonElement,
  reQueryButton: () => HTMLButtonElement | null,
  betweenPointerDownAndUp?: () => void,
): { sameButton: boolean; originalButtonConnected: boolean } {
  const rect = buttonBefore.getBoundingClientRect();
  const clientX = Math.round(rect.left + rect.width / 2);
  const clientY = Math.round(rect.top + rect.height / 2);
  const common: MouseEventInit = {
    bubbles: true,
    cancelable: true,
    composed: true,
    button: 0,
    buttons: 1,
    clientX,
    clientY,
  };

  buttonBefore.dispatchEvent(new PointerEvent('pointerdown', { ...common, pointerId: 1, isPrimary: true }));
  buttonBefore.dispatchEvent(new MouseEvent('mousedown', common));
  buttonBefore.focus();

  betweenPointerDownAndUp?.();

  const buttonAtPointerUp = reQueryButton();
  const originalButtonConnected = buttonBefore.isConnected;
  const sameButton = buttonAtPointerUp === buttonBefore && originalButtonConnected;

  const targetForUp = buttonAtPointerUp ?? buttonBefore;
  targetForUp.dispatchEvent(new PointerEvent('pointerup', { ...common, buttons: 0, pointerId: 1, isPrimary: true }));
  targetForUp.dispatchEvent(new MouseEvent('mouseup', { ...common, buttons: 0 }));
  if (sameButton) {
    targetForUp.dispatchEvent(new MouseEvent('click', { ...common, buttons: 0 }));
  }

  return { sameButton, originalButtonConnected };
}

describe('OrdersComponent (AG Grid History Action Buttons & Pointer Stability)', () => {
  let fixture: ComponentFixture<OrdersComponent>;
  let component: OrdersComponent;
  let apiSpy: jasmine.SpyObj<ApiService>;
  let currentUser: User;
  let orderUpdates$: Subject<unknown>;
  let wsReconnected$: Subject<void>;
  let completedOrder: Order;
  let invoicePrintSpy: jasmine.SpyObj<OrderInvoicePrintService>;

  beforeEach(async () => {
    currentUser = {
      id: 10,
      email: 'owner@bistro.local',
      role: 'owner',
      tenant_id: 1,
    };
    orderUpdates$ = new Subject<unknown>();
    wsReconnected$ = new Subject<void>();
    completedOrder = {
      id: 101,
      table_id: 7,
      table_name: 'T7',
      order_channel: 'table',
      status: 'paid',
      total_cents: 2450,
      paid_at: '2026-12-26T12:00:00Z',
      created_at: '2026-12-26T11:30:00Z',
      items: [
        {
          id: 501,
          product_id: 12,
          product_name: 'Paneer Tikka',
          quantity: 1,
          price_cents: 2450,
          status: 'delivered',
          removed_by_customer: false,
        },
      ],
    };

    const billingCustomers: BillingCustomer[] = [
      {
        id: 33,
        name: 'Acme Dining Ltd',
        company_name: 'Acme Dining Ltd',
        email: 'ap@acme.test',
        tax_id: 'TX123',
        created_at: '2026-12-01T10:00:00Z',
      },
    ];

    apiSpy = jasmine.createSpyObj<ApiService>(
      'ApiService',
      [
        'getCurrentUser',
        'getOrders',
        'getTenantSettings',
        'getOrderPaymentPolicy',
        'getCouriers',
        'getProducts',
        'getTablesWithStatus',
        'connectWebSocket',
        'getBillingCustomers',
        'getTenantProducts',
        'getStaffMenuToken',
        'getOrderFiscalInvoice',
        'deleteOrder',
        'waitForInitialAuthCheck',
        'ensureTenantUiModulesLoaded',
        'getScheduleNotification',
        'listWebAuthnCredentials',
        'isUiModuleEnabled',
        'logout',
      ],
      {
        orderUpdates$: orderUpdates$.asObservable(),
        wsReconnected$: wsReconnected$.asObservable(),
        user$: of(currentUser),
        workingPlanHasUpdates: signal(false),
        tenantDisplayName: signal('Bistro'),
        staffHomeMode: signal('dashboard' as const),
      },
    );

    apiSpy.getCurrentUser.and.callFake(() => currentUser);
    apiSpy.getOrders.and.callFake(() => of([{ ...completedOrder, items: [...completedOrder.items] }]));
    apiSpy.getTenantSettings.and.returnValue(of({ id: 1, name: 'Bistro', currency_code: 'USD', fiscal_mode: 'off' }));
    apiSpy.getOrderPaymentPolicy.and.returnValue(
      of({ can_unmark_paid: true, can_delete_paid_orders: true } as any),
    );
    apiSpy.getCouriers.and.returnValue(of([]));
    apiSpy.getProducts.and.returnValue(of([]));
    apiSpy.getTablesWithStatus.and.returnValue(of([]));
    apiSpy.getBillingCustomers.and.returnValue(of(billingCustomers));
    apiSpy.getTenantProducts.and.returnValue(of([]));
    apiSpy.getStaffMenuToken.and.returnValue(of({ token: 'staff-tok', table_token: 'tbl-tok' } as any));
    apiSpy.getOrderFiscalInvoice.and.returnValue(of(null as any));
    apiSpy.deleteOrder.and.returnValue(of({ status: 'deleted', order_id: 101 }));
    apiSpy.waitForInitialAuthCheck.and.returnValue(of(undefined));
    apiSpy.ensureTenantUiModulesLoaded.and.returnValue(of(undefined));
    apiSpy.getScheduleNotification.and.returnValue(of({ has_updates: false }));
    apiSpy.listWebAuthnCredentials.and.returnValue(of([]));
    apiSpy.isUiModuleEnabled.and.returnValue(true);
    apiSpy.logout.and.returnValue(of(undefined));

    invoicePrintSpy = jasmine.createSpyObj<OrderInvoicePrintService>('OrderInvoicePrintService', ['printInvoice']);
    invoicePrintSpy.printInvoice.and.returnValue(Promise.resolve());

    await TestBed.configureTestingModule({
      imports: [OrdersComponent],
      providers: [
        provideHttpClient(),
        provideRouter([]),
        provideTranslateService({ fallbackLang: 'en' }),
        PermissionService,
        { provide: ApiService, useValue: apiSpy },
        { provide: OrderInvoicePrintService, useValue: invoicePrintSpy },
        {
          provide: PrintBridgeService,
          useValue: { tryEnqueue: async () => ({ ok: false, via: 'fallback', reason: 'offline' }) },
        },
        {
          provide: AudioService,
          useValue: {
            playUrgentWaiterAlert: () => undefined,
            playRestaurantOrderChange: () => undefined,
          },
        },
        {
          provide: WaiterAlertService,
          useValue: {
            add: () => ({ id: 'a1', tableName: 'T7', message: '', type: 'call_waiter' }),
            firstPending: () => null,
            remove: () => undefined,
          },
        },
        {
          provide: ConnectivityService,
          useValue: {
            isOnline: signal(true),
            status: signal('online' as const),
          },
        },
        {
          provide: OfflineOrderQueueService,
          useValue: {
            cache: signal(null),
            openOrders: signal([]),
            queue: signal([]),
            pendingCount: signal(0),
            conflictCount: signal(0),
            cacheIsStale: signal(false),
            refreshCacheFromServer: () => undefined,
          },
        },
        {
          provide: ActivatedRoute,
          useValue: {
            snapshot: { queryParamMap: convertToParamMap({}) },
            queryParamMap: of(convertToParamMap({})),
          },
        },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(OrdersComponent);
    const hostEl = fixture.nativeElement as HTMLElement;
    hostEl.style.display = 'block';
    hostEl.style.width = '1400px';
    hostEl.style.height = '900px';
    component = fixture.componentInstance;
    fixture.detectChanges();
    component.viewMode.set('history');
    fixture.detectChanges();
  });

  afterEach(() => {
    fixture.destroy();
  });

  it('keeps columnDefs reference, getRowId, and action button DOM nodes stable across change detection and row updates', async () => {
    const colDefsBefore = component.columnDefs();
    expect(colDefsBefore.length).toBe(10);
    expect(component.getRowId({ data: completedOrder } as any)).toBe('101');

    const editBefore = await waitForGridButtons(fixture, 'button.btn-edit-order-row[data-order-id="101"]');
    const printBefore = await waitForGridButtons(fixture, 'button.btn-factura-row[data-order-id="101"]');
    const deleteBefore = await waitForGridButtons(fixture, 'button.btn-delete-order-row[data-order-id="101"]');

    // Trigger repeated change detection and simulate a fresh order array emission for row #101.
    fixture.detectChanges();
    component.orders.set([{ ...completedOrder, customer_name: 'Updated Name', items: [...completedOrder.items] }]);
    fixture.detectChanges();

    expect(component.columnDefs()).toBe(colDefsBefore);
    expect(fixture.nativeElement.querySelector('button.btn-edit-order-row[data-order-id="101"]')).toBe(editBefore);
    expect(fixture.nativeElement.querySelector('button.btn-factura-row[data-order-id="101"]')).toBe(printBefore);
    expect(fixture.nativeElement.querySelector('button.btn-delete-order-row[data-order-id="101"]')).toBe(deleteBefore);
    expect(editBefore.isConnected).toBeTrue();
    expect(printBefore.isConnected).toBeTrue();
    expect(deleteBefore.isConnected).toBeTrue();
  });

  it('opens the Edit Order modal on real pointer click even when CD and rowData update between pointerdown and pointerup', async () => {
    const editBtn = await waitForGridButtons(fixture, 'button.btn-edit-order-row[data-order-id="101"]');

    const result = performRealPointerClick(
      editBtn,
      () => fixture.nativeElement.querySelector('button.btn-edit-order-row[data-order-id="101"]'),
      () => {
        fixture.detectChanges();
        component.loadOrders();
        fixture.detectChanges();
      },
    );

    expect(result.originalButtonConnected).toBeTrue();
    expect(result.sameButton).toBeTrue();

    fixture.detectChanges();
    expect(component.editOrder()?.id).toBe(101);
    expect(fixture.nativeElement.querySelector('.modal-order-edit')).toBeTruthy();
  });

  it('opens the Print Factura modal on real pointer click without mutating the invoice service', async () => {
    const printBtn = await waitForGridButtons(fixture, 'button.btn-factura-row[data-order-id="101"]');

    const result = performRealPointerClick(
      printBtn,
      () => fixture.nativeElement.querySelector('button.btn-factura-row[data-order-id="101"]'),
      () => fixture.detectChanges(),
    );

    expect(result.originalButtonConnected).toBeTrue();
    expect(result.sameButton).toBeTrue();

    fixture.detectChanges();
    expect(component.facturaOrder()?.id).toBe(101);
    expect(apiSpy.getBillingCustomers).toHaveBeenCalledTimes(1);
    expect(fixture.nativeElement.querySelector('.modal-edit-order')).toBeTruthy();
    expect(invoicePrintSpy.printInvoice).not.toHaveBeenCalled();
  });

  it('does not trigger delete on pointerdown and preserves delete confirmation modal on real click', async () => {
    const deleteBtn = await waitForGridButtons(fixture, 'button.btn-delete-order-row[data-order-id="101"]');

    // Step 1: pointerdown alone must NEVER delete or open confirmation.
    deleteBtn.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 }));
    deleteBtn.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }));
    fixture.detectChanges();
    expect(component.confirmAction()).toBeNull();
    expect(apiSpy.deleteOrder).not.toHaveBeenCalled();

    // Step 2: complete real pointer interaction on the intact button.
    const sameAfterDown =
      fixture.nativeElement.querySelector('button.btn-delete-order-row[data-order-id="101"]') === deleteBtn;
    expect(sameAfterDown).toBeTrue();
    expect(deleteBtn.isConnected).toBeTrue();

    deleteBtn.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, button: 0 }));
    deleteBtn.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, button: 0 }));
    deleteBtn.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }));
    fixture.detectChanges();

    expect(component.confirmAction()).not.toBeNull();
    expect(apiSpy.deleteOrder).not.toHaveBeenCalled();

    component.handleConfirm();
    expect(apiSpy.deleteOrder).toHaveBeenCalledWith(101);
  });

  it('preserves keyboard accessibility (aria-label, suppressKeyboardEvent, Enter/Space click)', async () => {
    const editBtn = await waitForGridButtons(fixture, 'button.btn-edit-order-row[data-order-id="101"]');
    const printBtn = await waitForGridButtons(fixture, 'button.btn-factura-row[data-order-id="101"]');

    expect(editBtn.type).toBe('button');
    expect(editBtn.getAttribute('aria-label')).toBeTruthy();
    expect(printBtn.getAttribute('aria-label')).toBeTruthy();

    const colDefs = component.columnDefs();
    const editCol = colDefs.find((c) => c.colId === 'edit_order');
    expect(editCol?.suppressKeyboardEvent?.({ event: new KeyboardEvent('keydown', { key: 'Enter' }) } as any)).toBeTrue();
    expect(editCol?.suppressKeyboardEvent?.({ event: new KeyboardEvent('keydown', { key: ' ' }) } as any)).toBeTrue();

    editBtn.focus();
    expect(document.activeElement).toBe(editBtn);
    editBtn.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    editBtn.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 0 }));
    fixture.detectChanges();

    expect(component.editOrder()?.id).toBe(101);
  });

  it('does not call /billing-customers when role lacks billing_customer:read', async () => {
    currentUser = { id: 11, email: 'chef@bistro.local', role: 'kitchen', tenant_id: 1 };
    const kitchenFixture = TestBed.createComponent(OrdersComponent);
    const kitchenComp = kitchenFixture.componentInstance;
    kitchenFixture.detectChanges();

    apiSpy.getBillingCustomers.calls.reset();
    kitchenComp.openFacturaModal(completedOrder);
    kitchenComp.openOrderEdit(completedOrder);

    expect(apiSpy.getBillingCustomers).not.toHaveBeenCalled();
    kitchenFixture.destroy();
  });
});
