import { provideHttpClient } from '@angular/common/http';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';
import { provideTranslateService } from '@ngx-translate/core';
import { of } from 'rxjs';
import { ApiService } from '../services/api.service';
import { ApiErrorMessageService } from '../services/api-error-message.service';
import { PermissionService } from '../services/permission.service';
import { LoginComponent } from './login.component';
import { RegisterComponent } from './register.component';

describe('LoginComponent & RegisterComponent', () => {
  let apiSpy: jasmine.SpyObj<ApiService>;
  let permSpy: jasmine.SpyObj<PermissionService>;

  beforeEach(() => {
    apiSpy = jasmine.createSpyObj<ApiService>('ApiService', [
      'getPublicLegalUrls',
      'getWebAuthnConfig',
      'getPublicTenant',
      'getTenantLogoUrl',
      'login',
      'register',
      'recordRegisterPageVisit',
      'getSaasConfig',
      'verifyOwnerSignupEmail',
      'staffHomeMode',
      'isUiModuleEnabled',
    ]);
    apiSpy.getPublicLegalUrls.and.returnValue(of({ terms_of_service_url: null, privacy_policy_url: null } as any));
    apiSpy.getWebAuthnConfig.and.returnValue(of({ enabled: false } as any));
    apiSpy.recordRegisterPageVisit.and.returnValue(of({} as any));
    apiSpy.getSaasConfig.and.returnValue(of({ enabled: false } as any));
    apiSpy.staffHomeMode.and.returnValue('dashboard' as any);
    apiSpy.isUiModuleEnabled.and.returnValue(true);

    permSpy = jasmine.createSpyObj<PermissionService>('PermissionService', ['canAccessRoute']);
    permSpy.canAccessRoute.and.returnValue(true);

    TestBed.configureTestingModule({
      imports: [LoginComponent, RegisterComponent],
      providers: [
        provideHttpClient(),
        provideRouter([]),
        provideTranslateService({ fallbackLang: 'en' }),
        { provide: ApiService, useValue: apiSpy },
        { provide: PermissionService, useValue: permSpy },
        {
          provide: ApiErrorMessageService,
          useValue: { fromHttpError: (_err: unknown, fallback: string) => fallback },
        },
        {
          provide: ActivatedRoute,
          useValue: {
            snapshot: {
              queryParamMap: convertToParamMap({}),
              paramMap: convertToParamMap({}),
            },
            queryParams: of({}),
          },
        },
      ],
    });
  });

  it('LoginComponent initializes email/password form and validates email & required fields', () => {
    const fixture: ComponentFixture<LoginComponent> = TestBed.createComponent(LoginComponent);
    fixture.detectChanges();
    const comp = fixture.componentInstance;

    expect(comp.form.valid).toBeFalse();
    comp.form.patchValue({ username: 'invalid-email', password: 'Password123!' });
    expect(comp.form.valid).toBeFalse();
    comp.form.patchValue({ username: 'owner@restaurant.test', password: 'Password123!' });
    expect(comp.form.valid).toBeTrue();
    expect(fixture.nativeElement.querySelector('form')).toBeTruthy();
  });

  it('RegisterComponent validates required business/account fields, password match & OTP format', () => {
    const fixture: ComponentFixture<RegisterComponent> = TestBed.createComponent(RegisterComponent);
    fixture.detectChanges();
    const comp = fixture.componentInstance;

    expect(comp.accountForm.valid).toBeFalse();
    comp.accountForm.patchValue({
      tenant_name: 'Spice House',
      address: '12 Main St',
      phone: '+919876543210',
      full_name: 'Owner User',
      email: 'owner@amvara.de',
      password: 'Password123!',
      password_confirm: 'Mismatch!',
    });
    expect(comp.accountForm.hasError('passwordMismatch')).toBeTrue();
    expect(comp.accountForm.valid).toBeFalse();

    comp.accountForm.patchValue({ password_confirm: 'Password123!' });
    expect(comp.accountForm.valid).toBeTrue();

    expect(comp.verifyForm.valid).toBeFalse();
    comp.verifyForm.patchValue({ code: '654321' });
    expect(comp.verifyForm.valid).toBeTrue();
  });
});
