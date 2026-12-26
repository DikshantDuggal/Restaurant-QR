import { HttpErrorResponse, HttpHandlerFn, HttpRequest, provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { HttpClient } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { ActivatedRouteSnapshot, Router, RouterStateSnapshot, UrlTree, provideRouter } from '@angular/router';
import { provideTranslateService } from '@ngx-translate/core';
import { firstValueFrom, isObservable, of, throwError } from 'rxjs';
import { ApiService, User } from '../services/api.service';
import { PermissionService } from '../services/permission.service';
import { authGuard } from './auth.guard';
import { authInterceptor } from './auth.interceptor';
import { roleGuard } from './role.guard';
import { uiModuleGuard } from './ui-module.guard';

async function resolveGuard(res: unknown): Promise<boolean | UrlTree> {
  if (isObservable(res)) {
    return (await firstValueFrom(res)) as boolean | UrlTree;
  }
  return (await Promise.resolve(res)) as boolean | UrlTree;
}

describe('Auth, Role & UI Module Route Guards', () => {
  let apiSpy: jasmine.SpyObj<ApiService>;
  let permSpy: jasmine.SpyObj<PermissionService>;
  let router: Router;
  const dummyRoute = {} as ActivatedRouteSnapshot;

  beforeEach(() => {
    apiSpy = jasmine.createSpyObj<ApiService>('ApiService', [
      'getCurrentUser',
      'checkAuth',
      'getOtpStatus',
      'getSaasSubscription',
      'ensureTenantUiModulesLoaded',
      'isUiModuleEnabled',
    ]);
    permSpy = jasmine.createSpyObj<PermissionService>('PermissionService', ['hasRole']);

    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        { provide: ApiService, useValue: apiSpy },
        { provide: PermissionService, useValue: permSpy },
      ],
    });
    router = TestBed.inject(Router);
  });

  it('authGuard redirects unauthenticated visitors to /login', async () => {
    apiSpy.getCurrentUser.and.returnValue(null);
    apiSpy.checkAuth.and.returnValue(throwError(() => new Error('401')));

    const out = await resolveGuard(
      TestBed.runInInjectionContext(() => authGuard(dummyRoute, { url: '/orders' } as RouterStateSnapshot))
    );
    expect(out instanceof UrlTree).toBeTrue();
    expect(router.serializeUrl(out as UrlTree)).toBe('/login');
  });

  it('authGuard fails closed to /login when cached user session returns 401 on OTP check', async () => {
    const owner: User = { id: 1, email: 'owner@example.com', role: 'owner', tenant_id: 5 };
    apiSpy.getCurrentUser.and.returnValue(owner);
    apiSpy.getOtpStatus.and.returnValue(throwError(() => new HttpErrorResponse({ status: 401 })));

    const out = await resolveGuard(
      TestBed.runInInjectionContext(() => authGuard(dummyRoute, { url: '/customers' } as RouterStateSnapshot))
    );
    expect(out instanceof UrlTree).toBeTrue();
    expect(router.serializeUrl(out as UrlTree)).toBe('/login');
  });

  it('authGuard allows authenticated tenant owners with active trial/OTP ok', async () => {
    const owner: User = { id: 1, email: 'owner@example.com', role: 'owner', tenant_id: 5 };
    apiSpy.getCurrentUser.and.returnValue(owner);
    apiSpy.getOtpStatus.and.returnValue(of({ enabled: false, otp_enrollment_required: false } as any));
    apiSpy.getSaasSubscription.and.returnValue(of({ active: true, paywall_required: false } as any));

    const out = await resolveGuard(
      TestBed.runInInjectionContext(() => authGuard(dummyRoute, { url: '/dashboard' } as RouterStateSnapshot))
    );
    expect(out).toBeTrue();
  });

  it('roleGuard blocks waiter on admin route and redirects to /dashboard', async () => {
    const waiter: User = { id: 2, email: 'waiter@example.com', role: 'waiter', tenant_id: 5 };
    apiSpy.getCurrentUser.and.returnValue(waiter);
    permSpy.hasRole.and.returnValue(false);
    const navSpy = spyOn(router, 'navigate');

    const guard = roleGuard(['owner', 'admin']);
    const out = await resolveGuard(
      TestBed.runInInjectionContext(() => guard(dummyRoute, { url: '/settings' } as RouterStateSnapshot))
    );
    expect(out).toBeFalse();
    expect(navSpy).toHaveBeenCalledWith(['/dashboard']);
  });

  it('uiModuleGuard redirects disabled staff modules to /dashboard', async () => {
    apiSpy.ensureTenantUiModulesLoaded.and.returnValue(of({} as any));
    apiSpy.isUiModuleEnabled.and.returnValue(false);

    const guard = uiModuleGuard('inventory');
    const out = await resolveGuard(
      TestBed.runInInjectionContext(() => guard(dummyRoute, { url: '/inventory/items' } as RouterStateSnapshot))
    );
    expect(out instanceof UrlTree).toBeTrue();
    expect(router.serializeUrl(out as UrlTree)).toBe('/dashboard');
  });
});

describe('AuthInterceptor & ApiService WS Log Redaction', () => {
  afterEach(() => {
    TestBed.resetTestingModule();
  });

  it('logs out only once when /refresh returns 401 on an expired /billing-customers call', () => {
    const apiSpy = jasmine.createSpyObj<ApiService>('ApiService', ['refreshToken', 'logout']);
    apiSpy.logout.and.returnValue(of(undefined));

    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        provideHttpClient(withInterceptors([authInterceptor])),
        provideHttpClientTesting(),
        { provide: ApiService, useValue: apiSpy },
      ],
    });

    const http = TestBed.inject(HttpClient);
    const httpMock = TestBed.inject(HttpTestingController);
    const router = TestBed.inject(Router);
    spyOn(router, 'navigate').and.returnValue(Promise.resolve(true));

    apiSpy.refreshToken.and.callFake(() => http.post('/api/refresh', {}, { withCredentials: true }));

    let receivedStatus = 0;
    http.get('/api/billing-customers').subscribe({
      error: (err: HttpErrorResponse) => {
        receivedStatus = err.status;
      },
    });

    httpMock.expectOne('/api/billing-customers').flush('Unauthorized', { status: 401, statusText: 'Unauthorized' });
    httpMock.expectOne('/api/refresh').flush('No refresh token', { status: 401, statusText: 'Unauthorized' });
    httpMock.verify();

    expect(receivedStatus).toBe(401);
    expect(apiSpy.logout).toHaveBeenCalledTimes(1);
  });

  it('redacts the WebSocket access_token query value from browser console logs', () => {
    const fakeSockets: Array<{ onopen: (() => void) | null; onerror: (() => void) | null; onclose: ((ev: any) => void) | null; close: () => void }> = [];
    const origWs = (window as any).WebSocket;
    (window as any).WebSocket = function () {
      const sock = { onopen: null, onerror: null, onclose: null, close: () => undefined };
      fakeSockets.push(sock);
      return sock;
    };

    const logSpy = spyOn(console, 'log');
    const warnSpy = spyOn(console, 'warn');

    try {
      TestBed.configureTestingModule({
        providers: [
          provideHttpClient(),
          provideHttpClientTesting(),
          provideTranslateService({ fallbackLang: 'en' }),
          ApiService,
        ],
      });
      const service = TestBed.inject(ApiService);
      spyOn(service, 'getCurrentUser').and.returnValue({ id: 1, email: 'o@b.test', role: 'owner', tenant_id: 9 });
      spyOn(service, 'getWsToken').and.returnValue(of({ access_token: 'super-secret-jwt-token-123' }));

      service.connectWebSocket();
      expect(fakeSockets.length).toBe(1);
      fakeSockets[0].onopen?.();
      fakeSockets[0].onerror?.();

      const loggedText = [...logSpy.calls.allArgs(), ...warnSpy.calls.allArgs()]
        .flat()
        .map((v) => String(v))
        .join(' ');
      expect(loggedText).not.toContain('super-secret-jwt-token-123');
      expect(loggedText).toContain('[REDACTED]');
    } finally {
      (window as any).WebSocket = origWs;
    }
  });
});
