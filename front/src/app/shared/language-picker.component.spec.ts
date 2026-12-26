import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { provideTranslateService, TranslateService } from '@ngx-translate/core';
import { LanguageService, SUPPORTED_LANGUAGES } from '../services/language.service';
import { intlLocaleFromTranslate } from './intl-locale';
import { LanguagePickerComponent } from './language-picker.component';

describe('LanguageService & LanguagePickerComponent (English / Hindi / Punjabi)', () => {
  let fixture: ComponentFixture<LanguagePickerComponent>;
  let langService: LanguageService;
  let translate: TranslateService;

  beforeEach(async () => {
    localStorage.removeItem('pos_language');
    await TestBed.configureTestingModule({
      imports: [LanguagePickerComponent],
      providers: [provideRouter([]), provideTranslateService({ fallbackLang: 'en' })],
    }).compileComponents();

    langService = TestBed.inject(LanguageService);
    translate = TestBed.inject(TranslateService);
    fixture = TestBed.createComponent(LanguagePickerComponent);
    fixture.detectChanges();
  });

  it('exposes Hindi (hi) and Punjabi (pa) alongside existing languages', () => {
    const codes = SUPPORTED_LANGUAGES.map((l) => l.code);
    expect(codes).toContain('en');
    expect(codes).toContain('hi');
    expect(codes).toContain('pa');
    expect(codes).toContain('es');
    expect(codes).toContain('ar');
  });

  it('switches to Hindi and Punjabi with proper LTR dir and Intl locales', () => {
    langService.setLanguage('hi');
    expect(langService.currentLanguage()).toBe('hi');
    expect(langService.currentLocale()).toBe('hi-IN');
    expect(intlLocaleFromTranslate(translate)).toBe('hi-IN');

    langService.setLanguage('pa');
    expect(langService.currentLanguage()).toBe('pa');
    expect(langService.currentLocale()).toBe('pa-IN');
    expect(intlLocaleFromTranslate(translate)).toBe('pa-IN');
    expect(document.documentElement.dir).toBe('ltr');

    const formatted = new Intl.NumberFormat('pa-IN', {
      style: 'currency',
      currency: 'INR',
    }).format(125.5);
    expect(formatted).toContain('125.50');
  });
});
