import { provideHttpClient } from '@angular/common/http';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { provideRouter } from '@angular/router';
import { provideTranslateService } from '@ngx-translate/core';
import { Subject, of } from 'rxjs';
import {
  ApiService,
  CanvasTable,
  Floor,
  GuestAssistanceRequest,
  Order,
} from '../services/api.service';
import { AudioService } from '../services/audio.service';
import { PermissionService } from '../services/permission.service';
import { WaiterFloorComponent } from './waiter-floor.component';

describe('WaiterFloorComponent (assistance queue, sound toggle, WS resync & table transfer)', () => {
  let fixture: ComponentFixture<WaiterFloorComponent>;
  let component: WaiterFloorComponent;
  let apiSpy: jasmine.SpyObj<ApiService>;
  let audioSpy: jasmine.SpyObj<AudioService>;
  let orderUpdates$: Subject<unknown>;
  let reservationUpdates$: Subject<unknown>;
  let wsReconnected$: Subject<void>;
  let assistanceRows: GuestAssistanceRequest[];

  const sampleFloor: Floor = {
    id: 1,
    name: 'Main Room',
    sort_order: 0,
    decorations: [],
  };

  const table1: CanvasTable = {
    id: 10,
    floor_id: 1,
    name: 'T1',
    seat_count: 4,
    x_position: 100,
    y_position: 100,
    is_active: true,
    active_order_id: 501,
    operational_status: 'open_order',
    payment_status: 'pending',
  };

  const table2: CanvasTable = {
    id: 11,
    floor_id: 1,
    name: 'T2',
    seat_count: 4,
    x_position: 240,
    y_position: 100,
    is_active: false,
    operational_status: 'available',
    payment_status: 'none',
  };

  const sampleOrder: Order = {
    id: 501,
    table_id: 10,
    table_name: 'T1',
    order_channel: 'table',
    status: 'preparing',
    total_cents: 1850,
    created_at: new Date(Date.now() - 20 * 60 * 1000).toISOString(),
    items: [
      {
        id: 1,
        product_id: 7,
        product_name: 'Butter Naan',
        category: 'Mains',
        quantity: 2,
        price_cents: 450,
        status: 'preparing',
      },
    ],
  };

  beforeEach(async () => {
    localStorage.removeItem('satisfecho_wf_sound_99');
    orderUpdates$ = new Subject<unknown>();
    reservationUpdates$ = new Subject<unknown>();
    wsReconnected$ = new Subject<void>();
    assistanceRows = [
      {
        id: 71,
        table_id: 10,
        table_name: 'T1',
        floor_name: 'Main Room',
        category: 'water',
        status: 'NEW',
        message: 'Two glasses please',
        created_at: new Date().toISOString(),
      },
    ];

    apiSpy = jasmine.createSpyObj<ApiService>(
      'ApiService',
      [
        'getCurrentUser',
        'getTenantSettings',
        'getTenantLogoUrl',
        'getFloors',
        'getTablesWithStatus',
        'getOrders',
        'getReservations',
        'getWaitingList',
        'waitForInitialAuthCheck',
        'getWaiters',
        'connectWebSocket',
        'listStaffAssistanceRequests',
        'acknowledgeAssistanceRequest',
        'startAssistanceRequest',
        'resolveAssistanceRequest',
        'cancelAssistanceRequestStaff',
        'transferOrderTable',
        'ensureTenantUiModulesLoaded',
        'getScheduleNotification',
        'listWebAuthnCredentials',
        'isUiModuleEnabled',
        'logout',
      ],
      {
        orderUpdates$: orderUpdates$.asObservable(),
        reservationUpdates$: reservationUpdates$.asObservable(),
        wsReconnected$: wsReconnected$.asObservable(),
        user$: of({
          id: 99,
          email: 'waiter@test.local',
          role: 'waiter' as const,
          tenant_id: 1,
        }),
        workingPlanHasUpdates: signal(false),
        tenantDisplayName: signal('Bistro'),
        staffHomeMode: signal('waiter_floor' as const),
      },
    );

    apiSpy.getCurrentUser.and.returnValue({
      id: 99,
      email: 'waiter@test.local',
      role: 'waiter',
      tenant_id: 1,
    });
    apiSpy.getTenantSettings.and.returnValue(of({ id: 1, name: 'Bistro', currency_code: 'USD' }));
    apiSpy.getTenantLogoUrl.and.returnValue('');
    apiSpy.getFloors.and.returnValue(of([sampleFloor]));
    apiSpy.getTablesWithStatus.and.returnValue(of([table1, table2]));
    apiSpy.getOrders.and.returnValue(of([sampleOrder]));
    apiSpy.getReservations.and.returnValue(of([]));
    apiSpy.getWaitingList.and.returnValue(of([]));
    apiSpy.waitForInitialAuthCheck.and.returnValue(of(undefined));
    apiSpy.ensureTenantUiModulesLoaded.and.returnValue(of(undefined));
    apiSpy.getScheduleNotification.and.returnValue(of({ has_updates: false }));
    apiSpy.listWebAuthnCredentials.and.returnValue(of([]));
    apiSpy.isUiModuleEnabled.and.returnValue(true);
    apiSpy.logout.and.returnValue(of(undefined));
    apiSpy.getWaiters.and.returnValue(of([]));
    apiSpy.listStaffAssistanceRequests.and.callFake(() => of({ requests: assistanceRows }));
    apiSpy.acknowledgeAssistanceRequest.and.callFake((id: number) => {
      assistanceRows = assistanceRows.map((r) =>
        r.id === id ? { ...r, status: 'ACKNOWLEDGED' } : r,
      );
      return of({ request: assistanceRows[0] });
    });
    apiSpy.resolveAssistanceRequest.and.callFake((id: number) => {
      assistanceRows = assistanceRows.map((r) => (r.id === id ? { ...r, status: 'RESOLVED' } : r));
      return of({ request: assistanceRows[0] });
    });
    apiSpy.transferOrderTable.and.returnValue(
      of({
        order_id: 501,
        from_table_id: 10,
        from_table_name: 'T1',
        to_table_id: 11,
        to_table_name: 'T2',
        source_freed: true,
        moved_reservations: 0,
        moved_assistance_requests: 1,
      }),
    );

    audioSpy = jasmine.createSpyObj<AudioService>('AudioService', [
      'setEnabled',
      'isEnabled',
      'playPing',
      'playUrgentWaiterAlert',
      'playDishReadyAlert',
      'unlock',
    ]);
    audioSpy.unlock.and.returnValue(Promise.resolve());

    await TestBed.configureTestingModule({
      imports: [WaiterFloorComponent],
      providers: [
        provideHttpClient(),
        provideRouter([]),
        provideTranslateService({ fallbackLang: 'en' }),
        { provide: ApiService, useValue: apiSpy },
        { provide: AudioService, useValue: audioSpy },
        {
          provide: PermissionService,
          useValue: {
            getCurrentUser: () => ({ id: 99, role: 'waiter', tenant_id: 1 }),
            hasPermission: (_u: unknown, perm: string) =>
              perm === 'order:update_status' || perm === 'table:read' || perm === 'order:read',
            canAccessRoute: () => true,
            isAdmin: () => false,
          },
        },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(WaiterFloorComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  afterEach(() => {
    fixture.destroy();
    localStorage.removeItem('satisfecho_wf_sound_99');
  });

  it('loads active guest assistance queue and acknowledges/resolves requests', () => {
    expect(component.activeAssistanceRequests().length).toBe(1);
    expect(component.newAssistanceCount()).toBe(1);

    const ackBtn = fixture.nativeElement.querySelector(
      '[data-testid="waiter-floor-assistance-ack-71"]',
    ) as HTMLButtonElement | null;
    expect(ackBtn).toBeTruthy();
    ackBtn?.click();
    fixture.detectChanges();

    expect(apiSpy.acknowledgeAssistanceRequest).toHaveBeenCalledWith(71);
    expect(component.newAssistanceCount()).toBe(0);

    const resolveBtn = fixture.nativeElement.querySelector(
      '[data-testid="waiter-floor-assistance-resolve-71"]',
    ) as HTMLButtonElement | null;
    resolveBtn?.click();
    fixture.detectChanges();

    expect(apiSpy.resolveAssistanceRequest).toHaveBeenCalledWith(71);
    expect(component.activeAssistanceRequests().length).toBe(0);
  });

  it('toggles waiter notification audio and reacts to real-time WS events and reconnects', () => {
    expect(component.soundEnabled()).toBeTrue();
    orderUpdates$.next({ type: 'guest_assistance_created', request_id: 72 });
    expect(audioSpy.playUrgentWaiterAlert).toHaveBeenCalledTimes(1);

    const soundBtn = fixture.nativeElement.querySelector(
      '[data-testid="waiter-floor-sound-toggle"]',
    ) as HTMLButtonElement | null;
    soundBtn?.click();
    fixture.detectChanges();

    expect(component.soundEnabled()).toBeFalse();
    expect(audioSpy.setEnabled).toHaveBeenCalledWith(false);
    expect(localStorage.getItem('satisfecho_wf_sound_99')).toBe('false');

    orderUpdates$.next({ type: 'guest_assistance_created', request_id: 73 });
    expect(audioSpy.playUrgentWaiterAlert).toHaveBeenCalledTimes(1);

    const callsBefore = apiSpy.getTablesWithStatus.calls.count();
    wsReconnected$.next();
    expect(apiSpy.getTablesWithStatus.calls.count()).toBeGreaterThan(callsBefore);
  });

  it('marks old open checks as delayed and submits atomic table transfer', () => {
    const delayedOpen = component.stripCues().find((c) => c.kind === 'open_check');
    expect(delayedOpen?.delayed).toBeTrue();

    component.openTransferModal(sampleOrder);
    component.transferTargetTableId = 11;
    component.transferReason = 'Window booth';
    component.submitTransferTable();

    expect(apiSpy.transferOrderTable).toHaveBeenCalledWith(501, 11, 'Window booth');
    expect(component.transferOrder()).toBeNull();
    expect(component.selectedTableId()).toBe(11);
  });
});
