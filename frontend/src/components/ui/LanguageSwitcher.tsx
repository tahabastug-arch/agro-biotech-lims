import React from 'react';
import { useI18n } from '../../i18n/index.js';

export interface LanguageSwitcherProps {
  compact?: boolean;
  testId?: string;
}

export const LanguageSwitcher: React.FC<LanguageSwitcherProps> = ({
  compact = false,
  testId = 'language-switcher',
}) => {
  const { locale, setLocale, t } = useI18n();

  return (
    <div
      className={`lang-switcher${compact ? ' compact' : ''}`}
      role="group"
      aria-label={t('common.languageSwitcherAria')}
      data-testid={testId}
      data-locale={locale}
    >
      <button
        type="button"
        className={`lang-switcher-btn${locale === 'tr' ? ' active' : ''}`}
        data-testid={`${testId}-tr`}
        aria-pressed={locale === 'tr'}
        aria-label={t('common.switchToTr')}
        title={t('common.switchToTr')}
        onClick={() => setLocale('tr')}
      >
        TR
      </button>
      <span className="lang-switcher-sep" aria-hidden="true">
        |
      </span>
      <button
        type="button"
        className={`lang-switcher-btn${locale === 'en' ? ' active' : ''}`}
        data-testid={`${testId}-en`}
        aria-pressed={locale === 'en'}
        aria-label={t('common.switchToEn')}
        title={t('common.switchToEn')}
        onClick={() => setLocale('en')}
      >
        EN
      </button>
    </div>
  );
};
