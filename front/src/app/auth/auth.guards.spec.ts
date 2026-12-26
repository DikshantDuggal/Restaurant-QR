import { TestBed } from '@angular/core/testing';
import { ActivatedRouteSnapshot, Router, RouterStateSnapshot, UrlTree, provideRouter } from '@angular/router';
import { firstValueFrom, isObservable, of, throwError } from 'rxjs';
import { ApiService, User } from '../services/api.service';
import { PermissionService } from '../services/permission.service';
import { authGuard } from './auth.guard';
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
