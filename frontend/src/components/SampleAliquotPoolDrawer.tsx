import React, { useEffect, useMemo, useState } from 'react';
import {
  aliquotSampleApi,
  listStorageContainersApi,
  poolSamplesApi,
} from '../api/client.js';
import { useI18n } from '../i18n/index.js';
import type {
  SampleItem,
  SampleRelationshipType,
  StorageContainerSummary,
} from '../types/api.js';
import { Drawer } from './ui/Drawer.js';
import { UnitSelector } from './UnitSelector.js';

interface SampleAliquotPoolDrawerProps {
  open: boolean;
  mode: 'aliquot' | 'pool';
  parentSample: SampleItem | null;
  availableSamples: SampleItem[];
  onClose: () => void;
  onSuccess: (message: string, focusSampleId?: string) => void;
}

export const SampleAliquotPoolDrawer: React.FC<SampleAliquotPoolDrawerProps> = ({
  open,
  mode,
  parentSample,
  availableSamples,
  onClose,
  onSuccess,
}) => {
  const { t, formatNumber } = useI18n();
  const [containers, setContainers] = useState<StorageContainerSummary[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Aliquot state
  const [count, setCount] = useState('4');
  const [relationshipType, setRelationshipType] =
    useState<Exclude<SampleRelationshipType, 'pool_input'>>('aliquot');
  const [codePrefix, setCodePrefix] = useState('');
  const [quantityPerAliquot, setQuantityPerAliquot] = useState('');
  const [unitId, setUnitId] = useState<string | null>(null);
  const [deductFromParent, setDeductFromParent] = useState(false);
  const [ratioOrVolume, setRatioOrVolume] = useState('');
  const [notes, setNotes] = useState('');
  const [autoPlaceContainerId, setAutoPlaceContainerId] = useState('');
  const [fillOrder, setFillOrder] = useState<'row_major' | 'col_major'>('row_major');

  // Pool state
  const [poolSearch, setPoolSearch] = useState('');
  const [selectedSourceIds, setSelectedSourceIds] = useState<string[]>([]);
  const [poolCode, setPoolCode] = useState('');
  const [poolName, setPoolName] = useState('');
  const [poolQuantity, setPoolQuantity] = useState('');

  useEffect(() => {
    if (!open) return;
    setErrorMsg(null);
    if (mode === 'aliquot' && parentSample) {
      setCount('4');
      setRelationshipType('aliquot');
      setCodePrefix(`${parentSample.sampleCode}-ALQ`);
      setQuantityPerAliquot('');
      setUnitId(parentSample.unitId ?? null);
      setDeductFromParent(false);
      setRatioOrVolume('');
      setNotes('');
      setAutoPlaceContainerId('');
      setFillOrder('row_major');
    } else if (mode === 'pool') {
      setPoolSearch('');
      setSelectedSourceIds(parentSample ? [parentSample.id] : []);
      setPoolCode(`POOL-${new Date().toISOString().slice(2, 10).replace(/-/g, '')}`);
      setPoolName('');
      setPoolQuantity('');
      setUnitId(parentSample?.unitId ?? null);
      setRatioOrVolume('');
      setNotes('');
      setAutoPlaceContainerId('');
    }

    void listStorageContainersApi({ activeOnly: true })
      .then((res) => setContainers(res.items))
      .catch(() => setContainers([]));
  }, [open, mode, parentSample]);

  const filteredPoolCandidates = useMemo(() => {
    const q = poolSearch.trim().toLowerCase();
    return availableSamples.filter((s) => {
      if (s.status === 'archived') return false;
      if (!q) return true;
      return (
        s.sampleCode.toLowerCase().includes(q) ||
        s.name.toLowerCase().includes(q)
      );
    });
  }, [availableSamples, poolSearch]);

  const toggleSourceSample = (id: string) => {
    setSelectedSourceIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setErrorMsg(null);

    try {
      if (mode === 'aliquot') {
        if (!parentSample) {
          throw new Error(t('lineage.aliquot.errorNoParent'));
        }
        const parsedQty =
          quantityPerAliquot.trim() !== '' ? Number(quantityPerAliquot) : null;
        const res = await aliquotSampleApi(parentSample.id, {
          count: Number(count),
          relationshipType,
          codePrefix: codePrefix.trim() || undefined,
          quantityPerAliquot: parsedQty,
          unitId,
          deductFromParent,
          ratioOrVolume: ratioOrVolume.trim() || null,
          notes: notes.trim() || null,
          autoPlaceContainerId: autoPlaceContainerId || null,
          fillOrder,
        });
        const message =
          res.placements.length > 0
            ? t('lineage.aliquot.successWithPlacement', {
                code: parentSample.sampleCode,
                count: res.aliquots.length,
                containerCode: res.placements[0]!.containerCode,
                slots: res.placements.map((p) => p.slotLabel).join(', '),
              })
            : t('lineage.aliquot.success', {
                code: parentSample.sampleCode,
                count: res.aliquots.length,
              });
        onSuccess(message, parentSample.id);
      } else {
        if (selectedSourceIds.length < 2) {
          throw new Error(t('lineage.pool.errorMinSources'));
        }
        const parsedQty =
          poolQuantity.trim() !== '' ? Number(poolQuantity) : null;
        const res = await poolSamplesApi({
          sourceSampleIds: selectedSourceIds,
          sampleCode: poolCode.trim(),
          name: poolName.trim(),
          quantity: parsedQty,
          unitId,
          ratioOrVolume: ratioOrVolume.trim() || null,
          notes: notes.trim() || null,
          autoPlaceContainerId: autoPlaceContainerId || null,
        });
        onSuccess(
          t('lineage.pool.success', {
            count: selectedSourceIds.length,
            code: res.sample.sampleCode,
          }),
          res.sample.id
        );
      }
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : t('lineage.drawer.errorFallback')
      );
    } finally {
      setSubmitting(false);
    }
  };

  const title =
    mode === 'aliquot'
      ? t('lineage.aliquot.drawerTitle', { code: parentSample?.sampleCode ?? '' })
      : t('lineage.pool.drawerTitle');

  const subtitle =
    mode === 'aliquot'
      ? t('lineage.aliquot.drawerSubtitle')
      : t('lineage.pool.drawerSubtitle');

  return (
    <Drawer open={open} onClose={onClose} title={title} subtitle={subtitle} size="md">
      <form
        onSubmit={handleSubmit}
        className="drawer-form-stack"
        data-testid={`sample-${mode}-form`}
      >
        {errorMsg && (
          <div className="error-banner" role="alert">
            {errorMsg}
          </div>
        )}

        {mode === 'aliquot' ? (
          <>
            <div className="form-grid-2">
              <label className="form-field">
                <span>{t('lineage.aliquot.typeLabel')}</span>
                <select
                  aria-label={t('lineage.aliquot.typeLabel')}
                  value={relationshipType}
                  onChange={(e) => {
                    const next = e.target.value as Exclude<
                      SampleRelationshipType,
                      'pool_input'
                    >;
                    setRelationshipType(next);
                    if (parentSample) {
                      const suffixMap = {
                        aliquot: 'ALQ',
                        dilution: 'DIL',
                        extract: 'EXT',
                        split: 'SPL',
                      };
                      setCodePrefix(`${parentSample.sampleCode}-${suffixMap[next]}`);
                    }
                  }}
                >
                  <option value="aliquot">{t('lineage.aliquot.typeOption.aliquot')}</option>
                  <option value="dilution">{t('lineage.aliquot.typeOption.dilution')}</option>
                  <option value="extract">{t('lineage.aliquot.typeOption.extract')}</option>
                  <option value="split">{t('lineage.aliquot.typeOption.split')}</option>
                </select>
              </label>

              <label className="form-field">
                <span>{t('lineage.aliquot.countLabel')}</span>
                <input
                  type="number"
                  min={1}
                  max={96}
                  required
                  aria-label={t('lineage.aliquot.countAria')}
                  value={count}
                  onChange={(e) => setCount(e.target.value)}
                />
              </label>
            </div>

            <div className="form-grid-2">
              <label className="form-field">
                <span>{t('lineage.aliquot.codePrefixLabel')}</span>
                <input
                  type="text"
                  maxLength={56}
                  value={codePrefix}
                  onChange={(e) => setCodePrefix(e.target.value)}
                  placeholder={t('lineage.aliquot.codePrefixPlaceholder')}
                />
              </label>
              <label className="form-field">
                <span>{t('lineage.aliquot.ratioLabel')}</span>
                <input
                  type="text"
                  maxLength={120}
                  value={ratioOrVolume}
                  onChange={(e) => setRatioOrVolume(e.target.value)}
                  placeholder={t('lineage.aliquot.ratioPlaceholder')}
                />
              </label>
            </div>

            <div className="form-grid-2">
              <label className="form-field">
                <span>{t('lineage.aliquot.quantityLabel')}</span>
                <input
                  type="number"
                  step="any"
                  min={0}
                  value={quantityPerAliquot}
                  onChange={(e) => setQuantityPerAliquot(e.target.value)}
                  placeholder={t('lineage.aliquot.quantityPlaceholder')}
                />
              </label>
              <div className="form-field">
                <span>{t('lineage.drawer.unitLabel')}</span>
                <UnitSelector value={unitId} onChange={setUnitId} />
              </div>
            </div>

            {parentSample?.quantity !== null &&
              parentSample?.quantity !== undefined && (
                <label className="checkbox-inline">
                  <input
                    type="checkbox"
                    checked={deductFromParent}
                    onChange={(e) => setDeductFromParent(e.target.checked)}
                  />
                  <span>
                    {t('lineage.aliquot.deductFromParent', {
                      available: `${formatNumber(parentSample.quantity)}${
                        parentSample.unitSymbol ? ` ${parentSample.unitSymbol}` : ''
                      }`,
                    })}
                  </span>
                </label>
              )}

            <div className="form-grid-2">
              <label className="form-field">
                <span>{t('lineage.aliquot.autoPlaceLabel')}</span>
                <select
                  aria-label={t('lineage.aliquot.autoPlaceAria')}
                  value={autoPlaceContainerId}
                  onChange={(e) => setAutoPlaceContainerId(e.target.value)}
                >
                  <option value="">{t('lineage.aliquot.noAutoPlace')}</option>
                  {containers.map((c) => (
                    <option key={c.id} value={c.id}>
                      {t('lineage.drawer.containerSlotsOption', {
                        code: c.code,
                        name: c.name,
                        available: c.availableSlots,
                        total: c.totalSlots,
                      })}
                    </option>
                  ))}
                </select>
              </label>

              {autoPlaceContainerId && (
                <label className="form-field">
                  <span>{t('lineage.aliquot.fillOrderLabel')}</span>
                  <select
                    value={fillOrder}
                    onChange={(e) =>
                      setFillOrder(e.target.value as 'row_major' | 'col_major')
                    }
                  >
                    <option value="row_major">{t('lineage.aliquot.fillOrderRow')}</option>
                    <option value="col_major">{t('lineage.aliquot.fillOrderCol')}</option>
                  </select>
                </label>
              )}
            </div>
          </>
        ) : (
          <>
            <div className="form-field">
              <span>{t('lineage.pool.sourcesLabel', { count: selectedSourceIds.length })}</span>
              <input
                type="search"
                placeholder={t('lineage.pool.searchPlaceholder')}
                value={poolSearch}
                onChange={(e) => setPoolSearch(e.target.value)}
              />
              <div className="pool-source-checklist">
                {filteredPoolCandidates.map((sample) => {
                  const checked = selectedSourceIds.includes(sample.id);
                  return (
                    <label
                      key={sample.id}
                      className={`pool-source-option ${checked ? 'checked' : ''}`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleSourceSample(sample.id)}
                      />
                      <code className="mono-code">{sample.sampleCode}</code>
                      <span>{sample.name}</span>
                    </label>
                  );
                })}
              </div>
            </div>

            <div className="form-grid-2">
              <label className="form-field">
                <span>{t('lineage.pool.codeLabel')}</span>
                <input
                  type="text"
                  required
                  minLength={2}
                  maxLength={64}
                  value={poolCode}
                  onChange={(e) => setPoolCode(e.target.value)}
                />
              </label>
              <label className="form-field">
                <span>{t('lineage.pool.nameLabel')}</span>
                <input
                  type="text"
                  required
                  minLength={2}
                  maxLength={200}
                  placeholder={t('lineage.pool.namePlaceholder')}
                  value={poolName}
                  onChange={(e) => setPoolName(e.target.value)}
                />
              </label>
            </div>

            <div className="form-grid-2">
              <label className="form-field">
                <span>{t('lineage.pool.quantityLabel')}</span>
                <input
                  type="number"
                  step="any"
                  min={0}
                  value={poolQuantity}
                  onChange={(e) => setPoolQuantity(e.target.value)}
                />
              </label>
              <div className="form-field">
                <span>{t('lineage.drawer.unitLabel')}</span>
                <UnitSelector value={unitId} onChange={setUnitId} />
              </div>
            </div>

            <div className="form-grid-2">
              <label className="form-field">
                <span>{t('lineage.pool.ratioLabel')}</span>
                <input
                  type="text"
                  maxLength={120}
                  value={ratioOrVolume}
                  onChange={(e) => setRatioOrVolume(e.target.value)}
                  placeholder={t('lineage.pool.ratioPlaceholder')}
                />
              </label>
              <label className="form-field">
                <span>{t('lineage.pool.autoPlaceLabel')}</span>
                <select
                  value={autoPlaceContainerId}
                  onChange={(e) => setAutoPlaceContainerId(e.target.value)}
                >
                  <option value="">{t('lineage.pool.noAutoPlace')}</option>
                  {containers.map((c) => (
                    <option key={c.id} value={c.id}>
                      {t('lineage.drawer.containerSlotsOption', {
                        code: c.code,
                        name: c.name,
                        available: c.availableSlots,
                        total: c.totalSlots,
                      })}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          </>
        )}

        <label className="form-field">
          <span>{t('lineage.drawer.notesLabel')}</span>
          <textarea
            rows={2}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder={t('lineage.drawer.notesPlaceholder')}
          />
        </label>

        <div className="drawer-footer-actions">
          <button type="button" className="secondary-btn" onClick={onClose}>
            {t('lineage.drawer.cancelBtn')}
          </button>
          <button
            type="submit"
            className="primary-btn"
            disabled={submitting}
            data-testid={`sample-${mode}-submit-btn`}
          >
            {submitting
              ? t('lineage.drawer.submitting')
              : mode === 'aliquot'
                ? t('lineage.aliquot.submitBtn')
                : t('lineage.pool.submitBtn')}
          </button>
        </div>
      </form>
    </Drawer>
  );
};
