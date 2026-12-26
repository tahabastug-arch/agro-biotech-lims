import React, { useEffect, useMemo, useState } from 'react';
import { fetchUnitsApi } from '../api/client.js';
import { useI18n } from '../i18n/index.js';
import type { UnitDefinitionItem } from '../types/api.js';

interface UnitSelectorProps {
  dimensionId?: string | null;
  dimensionKey?: string | null;
  value: string | null;
  onChange: (unitId: string | null) => void;
  disabled?: boolean;
  searchable?: boolean;
  units?: UnitDefinitionItem[];
  ariaLabel?: string;
}

export const UnitSelector: React.FC<UnitSelectorProps> = ({
  dimensionId,
  dimensionKey,
  value,
  onChange,
  disabled = false,
  searchable = false,
  units: providedUnits,
  ariaLabel,
}) => {
  const { t } = useI18n();
  const resolvedAriaLabel = ariaLabel ?? t('fields.unit.ariaLabel');
  const [loadedUnits, setLoadedUnits] = useState<UnitDefinitionItem[]>([]);
  const [search, setSearch] = useState('');

  useEffect(() => {
    if (providedUnits) return;
    let active = true;
    void fetchUnitsApi({
      dimensionId: dimensionId ?? undefined,
      dimensionKey: dimensionKey ?? undefined,
    })
      .then((res) => {
        if (active) setLoadedUnits(res.units);
      })
      .catch(() => {
        if (active) setLoadedUnits([]);
      });
    return () => {
      active = false;
    };
  }, [providedUnits, dimensionId, dimensionKey]);

  const allUnits = providedUnits ?? loadedUnits;

  const filteredUnits = useMemo(() => {
    const q = search.trim().toLowerCase();
    return allUnits.filter((u) => {
      if (dimensionId && u.dimensionId !== dimensionId) return false;
      if (dimensionKey && u.dimensionKey !== dimensionKey) return false;
      if (!q) return true;
      return (
        u.unitKey.toLowerCase().includes(q) ||
        u.displayName.toLowerCase().includes(q) ||
        u.symbol.toLowerCase().includes(q)
      );
    });
  }, [allUnits, dimensionId, dimensionKey, search]);

  return (
    <div style={{ display: 'flex', gap: '0.35rem', alignItems: 'center' }}>
      {searchable && (
        <input
          type="search"
          placeholder={t('fields.unit.searchPlaceholder')}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          disabled={disabled}
          className="search-input"
          style={{ maxWidth: '130px' }}
        />
      )}
      <select
        aria-label={resolvedAriaLabel}
        value={value ?? ''}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value ? e.target.value : null)}
      >
        <option value="">{t('fields.unit.selectPlaceholder')}</option>
        {filteredUnits.map((u) => (
          <option key={u.id} value={u.id}>
            {u.symbol} — {u.displayName}
          </option>
        ))}
      </select>
    </div>
  );
};
