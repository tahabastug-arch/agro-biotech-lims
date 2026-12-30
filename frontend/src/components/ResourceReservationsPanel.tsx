import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ApiClientError,
  cancelResourceReservationApi,
  createBookableResourceApi,
  createRecurringEquipmentReservationApi,
  createRecurringResourceReservationApi,
  createResourceReservationApi,
  deleteBookableResourceApi,
  deleteResourceReservationApi,
  downloadReservationsCalendarIcsApi,
  listBookableResourcesApi,
  listResourceReservationsApi,
  triggerBrowserDownload,
  updateBookableResourceApi,
} from '../api/client.js';
import type {
  ActiveLabContext,
  BookableResourceItem,
  BookableResourceStatus,
  BookableResourceType,
  EquipmentSummaryItem,
  ProjectSummaryItem,
  RecurrenceRule,
  RecurringConflictItem,
  ResourceReservationItem,
  StorageLocationItem,
} from '../types/api.js';
import { AdminDeleteConfirmDrawer } from './ui/AdminDeleteConfirmDrawer.js';
import { Drawer } from './ui/Drawer.js';
import { useI18n, type TranslationKey } from '../i18n/index.js';

const RESOURCE_TYPE_KEYS: Record<BookableResourceType, TranslationKey> = {
  laminar_hood: 'resources.type.laminar_hood',
  growth_chamber: 'resources.type.growth_chamber',
  greenhouse_zone: 'resources.type.greenhouse_zone',
  autoclave_room: 'resources.type.autoclave_room',
  clean_room: 'resources.type.clean_room',
  lab_bench: 'resources.type.lab_bench',
  other: 'resources.type.other',
};

const RESOURCE_STATUS_KEYS: Record<BookableResourceStatus, TranslationKey> = {
  available: 'resources.status.available',
  maintenance: 'resources.status.maintenance',
  out_of_service: 'resources.status.out_of_service',
};

const RESOURCE_STATUS_BADGE: Record<BookableResourceStatus, string> = {
  available: 'badge-success',
  maintenance: 'badge-warning',
  out_of_service: 'badge-danger',
};

const RECURRENCE_RULE_KEYS: Record<RecurrenceRule, TranslationKey> = {
  daily: 'resources.recurrence.daily',
  weekly: 'resources.recurrence.weekly',
  biweekly: 'resources.recurrence.biweekly',
  monthly: 'resources.recurrence.monthly',
};

const WEEKDAY_OPTIONS: ReadonlyArray<{ value: number; key: TranslationKey }> = [
  { value: 1, key: 'resources.weekday.mon' },
  { value: 2, key: 'resources.weekday.tue' },
  { value: 3, key: 'resources.weekday.wed' },
  { value: 4, key: 'resources.weekday.thu' },
  { value: 5, key: 'resources.weekday.fri' },
  { value: 6, key: 'resources.weekday.sat' },
  { value: 0, key: 'resources.weekday.sun' },
];

const DATE_TIME_OPTIONS: Intl.DateTimeFormatOptions = {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
};

function todayYmd(): string {
  return new Date().toISOString().slice(0, 10);
}

export interface RecurringReservationDrawerProps {
  open: boolean;
  onClose: () => void;
  targetType: 'resource' | 'equipment';
  targetId: string;
  targetLabel: string;
  projects: ProjectSummaryItem[];
  onCreated?: (summary: { createdCount: number; skippedCount: number }) => Promise<void> | void;
}

export const RecurringReservationDrawer: React.FC<RecurringReservationDrawerProps> = ({
  open,
  onClose,
  targetType,
  targetId,
  targetLabel,
  projects,
  onCreated,
}) => {
  const { t } = useI18n();
  const [title, setTitle] = useState('');
  const [purpose, setPurpose] = useState('');
  const [projectId, setProjectId] = useState('');
  const [recurrenceRule, setRecurrenceRule] = useState<RecurrenceRule>('weekly');
  const [intervalValue, setIntervalValue] = useState('1');
  const [daysOfWeek, setDaysOfWeek] = useState<number[]>([1, 3, 5]);
  const [seriesStartDate, setSeriesStartDate] = useState(todayYmd);
  const [seriesEndDate, setSeriesEndDate] = useState('');
  const [occurrenceCount, setOccurrenceCount] = useState('6');
  const [startTimeLocal, setStartTimeLocal] = useState('09:00');
  const [endTimeLocal, setEndTimeLocal] = useState('11:00');
  const [skipConflicts, setSkipConflicts] = useState(false);
  const [notes, setNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [conflicts, setConflicts] = useState<RecurringConflictItem[]>([]);
  const [resultBanner, setResultBanner] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setError(null);
      setConflicts([]);
      setResultBanner(null);
    }
  }, [open, targetId]);

  const toggleDay = (day: number) => {
    setDaysOfWeek((prev) =>
      prev.includes(day) ? prev.filter((d) => d !== day) : [...prev, day].sort((a, b) => a - b)
    );
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() || !purpose.trim()) {
      setError(t('resources.recurring.validationRequired'));
      return;
    }

    setSubmitting(true);
    setError(null);
    setConflicts([]);
    setResultBanner(null);

    const parsedInterval = Math.max(1, Math.min(12, Number(intervalValue) || 1));
    const parsedCount = occurrenceCount.trim() ? Number(occurrenceCount) : null;
    const tzOffsetMinutes = -new Date().getTimezoneOffset();

    const commonPayload = {
      title: title.trim(),
      purpose: purpose.trim(),
      projectId: projectId || null,
      recurrenceRule,
      intervalValue: parsedInterval,
      daysOfWeek:
        recurrenceRule === 'weekly' || recurrenceRule === 'biweekly' ? daysOfWeek : null,
      seriesStartDate,
      seriesEndDate: seriesEndDate.trim() || null,
      occurrenceCount: parsedCount,
      startTimeLocal,
      endTimeLocal,
      timezoneOffsetMinutes: tzOffsetMinutes,
      notes: notes.trim() || null,
      skipConflicts,
    };

    try {
      const res =
        targetType === 'resource'
          ? await createRecurringResourceReservationApi({
              resourceId: targetId,
              ...commonPayload,
            })
          : await createRecurringEquipmentReservationApi(targetId, commonPayload);

      setConflicts(res.skippedConflicts ?? []);
      const msg =
        res.skippedCount > 0
          ? t('resources.recurring.createdWithSkipped', {
              createdCount: res.createdCount,
              skippedCount: res.skippedCount,
            })
          : t('resources.recurring.createdSuccess', { createdCount: res.createdCount });
      setResultBanner(msg);
      await onCreated?.({ createdCount: res.createdCount, skippedCount: res.skippedCount });
      if (res.skippedCount === 0) {
        setTitle('');
        setPurpose('');
        setNotes('');
        onClose();
      }
    } catch (err) {
      if (err instanceof ApiClientError) {
        setError(err.message);
        const det = err.details as { conflicts?: RecurringConflictItem[] } | undefined;
        if (det?.conflicts && Array.isArray(det.conflicts)) {
          setConflicts(det.conflicts);
        }
      } else {
        setError(err instanceof Error ? err.message : t('resources.recurring.createError'));
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Drawer
      open={open}
      onClose={onClose}
      size="md"
      title={t('resources.recurring.drawerTitle')}
      subtitle={
        targetType === 'resource'
          ? t('resources.recurring.subtitleResource', { targetLabel })
          : t('resources.recurring.subtitleEquipment', { targetLabel })
      }
      footer={
        <div className="ui-action-row-end">
          <button type="button" className="btn-secondary" onClick={onClose} disabled={submitting}>
            {t('common.close')}
          </button>
          <button
            type="submit"
            form="recurring-reservation-form"
            className="btn-primary"
            data-testid="recurring-reservation-submit-btn"
            disabled={submitting}
          >
            {submitting ? t('resources.recurring.submitting') : t('resources.recurring.submitBtn')}
          </button>
        </div>
      }
    >
      <form
        id="recurring-reservation-form"
        onSubmit={(e) => void handleSubmit(e)}
        className="section-stack"
      >
        {error && (
          <div className="alert-error small-text" role="alert" data-testid="recurring-error-banner">
            {error}
          </div>
        )}
        {resultBanner && (
          <div className="alert-success small-text" role="status" data-testid="recurring-result-banner">
            {resultBanner}
          </div>
        )}

        {conflicts.length > 0 && (
          <div className="ui-subcard small-text" data-testid="recurring-conflicts-list">
            <strong>{t('resources.recurring.conflictsTitle', { count: conflicts.length })}</strong>
            <ul className="reservations-conflicts-list">
              {conflicts.map((c) => (
                <li key={`${c.date}-${c.conflictingReservationId}`}>
                  <span className="mono-code">{c.date}</span> — {c.conflictingTitle}
                </li>
              ))}
            </ul>
          </div>
        )}

        <label className="form-field">
          <span>{t('resources.form.titleLabel')}</span>
          <input
            type="text"
            required
            className="ui-input"
            data-testid="recurring-title-input"
            placeholder={t('resources.recurring.titlePlaceholder')}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
          />
        </label>

        <label className="form-field">
          <span>{t('resources.form.purposeLabel')}</span>
          <textarea
            rows={2}
            required
            className="ui-textarea"
            data-testid="recurring-purpose-input"
            placeholder={t('resources.recurring.purposePlaceholder')}
            value={purpose}
            onChange={(e) => setPurpose(e.target.value)}
          />
        </label>

        <div className="form-grid-2">
          <label className="form-field">
            <span>{t('resources.recurring.ruleLabel')}</span>
            <select
              className="ui-select"
              data-testid="recurring-rule-select"
              value={recurrenceRule}
              onChange={(e) => setRecurrenceRule(e.target.value as RecurrenceRule)}
            >
              {(Object.entries(RECURRENCE_RULE_KEYS) as Array<[RecurrenceRule, TranslationKey]>).map(
                ([k, labelKey]) => (
                  <option key={k} value={k}>
                    {t(labelKey)}
                  </option>
                )
              )}
            </select>
          </label>

          <label className="form-field">
            <span>{t('resources.recurring.intervalLabel')}</span>
            <input
              type="number"
              min={1}
              max={12}
              className="ui-input"
              value={intervalValue}
              onChange={(e) => setIntervalValue(e.target.value)}
            />
          </label>
        </div>

        {(recurrenceRule === 'weekly' || recurrenceRule === 'biweekly') && (
          <div className="form-field">
            <span>{t('resources.recurring.weekdaysLabel')}</span>
            <div className="reservations-weekdays-row">
              {WEEKDAY_OPTIONS.map((d) => {
                const active = daysOfWeek.includes(d.value);
                return (
                  <button
                    key={d.value}
                    type="button"
                    onClick={() => toggleDay(d.value)}
                    className={`tab-btn ${active ? 'active' : ''}`}
                  >
                    {t(d.key)}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        <div className="form-grid-2">
          <label className="form-field">
            <span>{t('resources.recurring.seriesStartLabel')}</span>
            <input
              type="date"
              required
              className="ui-input"
              data-testid="recurring-start-date-input"
              value={seriesStartDate}
              onChange={(e) => setSeriesStartDate(e.target.value)}
            />
          </label>

          <label className="form-field">
            <span>{t('resources.recurring.seriesEndLabel')}</span>
            <input
              type="date"
              className="ui-input"
              value={seriesEndDate}
              onChange={(e) => setSeriesEndDate(e.target.value)}
            />
          </label>
        </div>

        <div className="form-grid-3">
          <label className="form-field">
            <span>{t('resources.recurring.occurrenceCountLabel')}</span>
            <input
              type="number"
              min={1}
              max={52}
              className="ui-input"
              data-testid="recurring-count-input"
              value={occurrenceCount}
              onChange={(e) => setOccurrenceCount(e.target.value)}
            />
          </label>

          <label className="form-field">
            <span>{t('resources.recurring.startTimeLabel')}</span>
            <input
              type="time"
              required
              className="ui-input"
              data-testid="recurring-start-time-input"
              value={startTimeLocal}
              onChange={(e) => setStartTimeLocal(e.target.value)}
            />
          </label>

          <label className="form-field">
            <span>{t('resources.recurring.endTimeLabel')}</span>
            <input
              type="time"
              required
              className="ui-input"
              data-testid="recurring-end-time-input"
              value={endTimeLocal}
              onChange={(e) => setEndTimeLocal(e.target.value)}
            />
          </label>
        </div>

        <label className="form-field">
          <span>{t('resources.recurring.projectLabel')}</span>
          <select
            className="ui-select"
            value={projectId}
            onChange={(e) => setProjectId(e.target.value)}
          >
            <option value="">{t('resources.form.noProjectSelected')}</option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.code} — {p.title}
              </option>
            ))}
          </select>
        </label>

        <label className="filter-checkbox-label">
          <input
            type="checkbox"
            data-testid="recurring-skip-conflicts-checkbox"
            checked={skipConflicts}
            onChange={(e) => setSkipConflicts(e.target.checked)}
          />
          <span>{t('resources.recurring.skipConflictsLabel')}</span>
        </label>

        <label className="form-field">
          <span>{t('resources.form.notesLabel')}</span>
          <textarea
            rows={2}
            className="ui-textarea"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder={t('resources.recurring.notesPlaceholder')}
          />
        </label>
      </form>
    </Drawer>
  );
};

export interface ResourceReservationsPanelProps {
  activeLab: ActiveLabContext;
  projects: ProjectSummaryItem[];
  locations: StorageLocationItem[];
  equipmentList: EquipmentSummaryItem[];
}

export const ResourceReservationsPanel: React.FC<ResourceReservationsPanelProps> = ({
  activeLab,
  projects,
  locations,
  equipmentList,
}) => {
  const { t, formatDate } = useI18n();
  const canWrite = activeLab.role !== 'viewer';
  const isLabAdmin = activeLab.role === 'lab_admin';
  const [editDrawerOpen, setEditDrawerOpen] = useState(false);
  const [editSaving, setEditSaving] = useState(false);
  const [editForm, setEditForm] = useState({
    name: '',
    capacity: '',
    status: 'available' as BookableResourceStatus,
    bookingNotes: '',
    isActive: true,
  });
  const [deleteTarget, setDeleteTarget] = useState<
    | { kind: 'resource'; id: string; label: string; isActive: boolean }
    | { kind: 'reservation'; id: string; label: string }
    | null
  >(null);
  const [resources, setResources] = useState<BookableResourceItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [search, setSearch] = useState('');
  const [typeFilter, setTypeFilter] = useState<BookableResourceType | ''>('');
  const [statusFilter, setStatusFilter] = useState<BookableResourceStatus | ''>('');

  const [selectedResource, setSelectedResource] = useState<BookableResourceItem | null>(null);
  const [reservations, setReservations] = useState<ResourceReservationItem[]>([]);
  const [loadingReservations, setLoadingReservations] = useState(false);

  // Create resource drawer
  const [createDrawerOpen, setCreateDrawerOpen] = useState(false);
  const [resourceForm, setResourceForm] = useState({
    code: '',
    name: '',
    resourceType: 'laminar_hood' as BookableResourceType,
    locationId: '',
    equipmentId: '',
    capacity: '',
    status: 'available' as BookableResourceStatus,
    bookingNotes: '',
  });
  const [savingResource, setSavingResource] = useState(false);

  // Single reservation drawer
  const [singleReserveOpen, setSingleReserveOpen] = useState(false);
  const [singleForm, setSingleForm] = useState({
    title: '',
    purpose: '',
    startsAt: '',
    endsAt: '',
    projectId: '',
    notes: '',
  });
  const [savingSingle, setSavingSingle] = useState(false);

  // Recurring reservation drawer
  const [recurringOpen, setRecurringOpen] = useState(false);
  const [icsScope, setIcsScope] = useState<'lab' | 'mine'>('lab');
  const [exportingIcs, setExportingIcs] = useState(false);

  const loadResources = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await listBookableResourcesApi({
        ...(typeFilter ? { resourceType: typeFilter } : {}),
        ...(statusFilter ? { status: statusFilter } : {}),
        ...(search.trim() ? { search: search.trim() } : {}),
      });
      setResources(res.items);
      if (selectedResource) {
        const refreshed = res.items.find((r) => r.id === selectedResource.id) ?? null;
        setSelectedResource(refreshed);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : t('resources.error.loadList'));
    } finally {
      setLoading(false);
    }
  }, [typeFilter, statusFilter, search, selectedResource?.id, t]);

  const loadReservations = useCallback(async (resourceId: string) => {
    setLoadingReservations(true);
    try {
      const res = await listResourceReservationsApi(resourceId);
      setReservations(res.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('resources.error.loadReservations'));
    } finally {
      setLoadingReservations(false);
    }
  }, [t]);

  useEffect(() => {
    void loadResources();
  }, [loadResources]);

  useEffect(() => {
    if (selectedResource) {
      void loadReservations(selectedResource.id);
    } else {
      setReservations([]);
    }
  }, [selectedResource?.id, loadReservations]);

  const handleCreateResource = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!resourceForm.code.trim() || !resourceForm.name.trim()) return;
    setSavingResource(true);
    setError(null);
    setNotice(null);
    try {
      const created = await createBookableResourceApi({
        code: resourceForm.code.trim(),
        name: resourceForm.name.trim(),
        resourceType: resourceForm.resourceType,
        locationId: resourceForm.locationId || null,
        equipmentId: resourceForm.equipmentId || null,
        capacity: resourceForm.capacity.trim() ? Number(resourceForm.capacity) : null,
        status: resourceForm.status,
        bookingNotes: resourceForm.bookingNotes.trim() || null,
      });
      setCreateDrawerOpen(false);
      setResourceForm({
        code: '',
        name: '',
        resourceType: 'laminar_hood',
        locationId: '',
        equipmentId: '',
        capacity: '',
        status: 'available',
        bookingNotes: '',
      });
      setNotice(
        t('resources.msg.created', { code: created.resource.code, name: created.resource.name })
      );
      await loadResources();
      setSelectedResource(created.resource);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('resources.error.create'));
    } finally {
      setSavingResource(false);
    }
  };

  const handleStatusChange = async (resource: BookableResourceItem, nextStatus: BookableResourceStatus) => {
    setError(null);
    try {
      const updated = await updateBookableResourceApi(resource.id, { status: nextStatus });
      setNotice(
        t('resources.msg.statusUpdated', {
          code: updated.resource.code,
          status: t(RESOURCE_STATUS_KEYS[nextStatus]),
        })
      );
      await loadResources();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('resources.error.statusUpdate'));
    }
  };

  const handleCreateSingleReservation = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedResource) return;
    setSavingSingle(true);
    setError(null);
    setNotice(null);
    try {
      await createResourceReservationApi(selectedResource.id, {
        title: singleForm.title.trim(),
        purpose: singleForm.purpose.trim(),
        startsAt: new Date(singleForm.startsAt).toISOString(),
        endsAt: new Date(singleForm.endsAt).toISOString(),
        projectId: singleForm.projectId || null,
        notes: singleForm.notes.trim() || null,
      });
      setSingleReserveOpen(false);
      setSingleForm({ title: '', purpose: '', startsAt: '', endsAt: '', projectId: '', notes: '' });
      setNotice(t('resources.msg.singleReservationCreated'));
      await loadReservations(selectedResource.id);
      await loadResources();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('resources.error.reservationCreate'));
    } finally {
      setSavingSingle(false);
    }
  };

  const handleCancelReservation = async (reservationId: string) => {
    if (!selectedResource) return;
    setError(null);
    try {
      await cancelResourceReservationApi(reservationId);
      setNotice(t('resources.msg.reservationCancelled'));
      await loadReservations(selectedResource.id);
      await loadResources();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('resources.error.reservationCancel'));
    }
  };

  const handleExportIcs = async (resourceOnly = false) => {
    setExportingIcs(true);
    setError(null);
    try {
      const { blob, fileName } = await downloadReservationsCalendarIcsApi({
        scope: icsScope,
        ...(resourceOnly && selectedResource ? { resourceId: selectedResource.id } : {}),
      });
      triggerBrowserDownload(blob, fileName);
      setNotice(t('resources.msg.icsDownloaded', { fileName }));
    } catch (err) {
      setError(err instanceof Error ? err.message : t('resources.error.icsExport'));
    } finally {
      setExportingIcs(false);
    }
  };

  const availableCount = useMemo(
    () => resources.filter((r) => r.status === 'available' && r.isActive).length,
    [resources]
  );

  return (
    <div className="module-section reservations-panel" data-testid="resource-reservations-panel">
      <div className="section-header reservations-toolbar">
        <div className="small-text text-muted tabular-nums">
          {t('resources.summaryPrefix')} <strong>{resources.length}</strong>{' '}
          {t('resources.summarySuffix', { available: availableCount })}
        </div>
        <div className="section-actions reservations-actions">
          <select
            aria-label={t('resources.icsScopeAria')}
            className="ui-select ui-input-sm reservations-select-auto"
            value={icsScope}
            onChange={(e) => setIcsScope(e.target.value as 'lab' | 'mine')}
          >
            <option value="lab">{t('resources.icsScope.lab')}</option>
            <option value="mine">{t('resources.icsScope.mine')}</option>
          </select>
          <button
            type="button"
            className="btn-secondary"
            data-testid="resources-export-ics-btn"
            disabled={exportingIcs}
            onClick={() => void handleExportIcs(false)}
          >
            {exportingIcs ? t('resources.icsPreparing') : t('resources.exportIcsBtn')}
          </button>
          {canWrite && (
            <button
              type="button"
              className="btn-primary"
              data-testid="new-bookable-resource-btn"
              onClick={() => setCreateDrawerOpen(true)}
            >
              {t('resources.newResourceBtn')}
            </button>
          )}
        </div>
      </div>

      {error && (
        <div className="alert-error small-text" role="alert">
          {error}
        </div>
      )}
      {notice && (
        <div className="alert-success small-text" role="status">
          {notice}
        </div>
      )}

      <div className="filter-grid">
        <input
          type="text"
          className="ui-input filter-grid-search"
          placeholder={t('resources.filter.searchPlaceholder')}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <select
          className="ui-select"
          value={typeFilter}
          onChange={(e) => setTypeFilter(e.target.value as BookableResourceType | '')}
        >
          <option value="">{t('resources.filter.allTypes')}</option>
          {(
            Object.entries(RESOURCE_TYPE_KEYS) as Array<[BookableResourceType, TranslationKey]>
          ).map(([k, labelKey]) => (
            <option key={k} value={k}>
              {t(labelKey)}
            </option>
          ))}
        </select>
        <select
          className="ui-select"
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value as BookableResourceStatus | '')}
        >
          <option value="">{t('resources.filter.allStatuses')}</option>
          {(
            Object.entries(RESOURCE_STATUS_KEYS) as Array<[BookableResourceStatus, TranslationKey]>
          ).map(([k, labelKey]) => (
            <option key={k} value={k}>
              {t(labelKey)}
            </option>
          ))}
        </select>
      </div>

      <div className="table-wrap">
        <table className="data-table">
          <thead>
            <tr>
              <th>{t('resources.table.code')}</th>
              <th>{t('resources.table.name')}</th>
              <th>{t('resources.table.type')}</th>
              <th>{t('resources.table.locationEquipment')}</th>
              <th className="col-numeric">{t('resources.table.capacity')}</th>
              <th>{t('resources.table.status')}</th>
              <th className="col-numeric">{t('resources.table.upcoming')}</th>
              <th className="col-actions">{t('resources.table.actions')}</th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr>
                <td colSpan={8} className="empty-state">
                  {t('resources.loading')}
                </td>
              </tr>
            ) : resources.length === 0 ? (
              <tr>
                <td colSpan={8} className="empty-state">
                  {t('resources.empty')}
                </td>
              </tr>
            ) : (
              resources.map((r) => {
                const isSelected = selectedResource?.id === r.id;
                return (
                  <tr
                    key={r.id}
                    className={isSelected ? 'selected-row' : undefined}
                    data-testid={`resource-row-${r.code}`}
                  >
                    <td className="mono-code">{r.code}</td>
                    <td className="reservations-cell-text">
                      <strong>{r.name}</strong>
                      {r.bookingNotes && (
                        <div className="small-text text-muted">{r.bookingNotes}</div>
                      )}
                    </td>
                    <td>{t(RESOURCE_TYPE_KEYS[r.resourceType])}</td>
                    <td className="small-text reservations-cell-text">
                      {r.locationName || '—'}
                      {r.equipmentCode && (
                        <div className="text-muted mono-code">
                          {t('resources.table.linkedEquipment', { code: r.equipmentCode })}
                        </div>
                      )}
                    </td>
                    <td className="col-numeric">{r.capacity ?? '—'}</td>
                    <td>
                      <span className={`badge ${RESOURCE_STATUS_BADGE[r.status]}`}>
                        {t(RESOURCE_STATUS_KEYS[r.status])}
                      </span>
                    </td>
                    <td className="col-numeric mono-code">{r.upcomingReservationCount}</td>
                    <td className="col-actions">
                      <div className="reservations-row-actions">
                        <button
                          type="button"
                          className="btn-secondary btn-sm"
                          data-testid={`select-resource-${r.code}`}
                          onClick={() => setSelectedResource(r)}
                        >
                          {t('resources.table.calendarReserveBtn')}
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      {selectedResource && (
        <div className="panel reservations-detail-card" data-testid="selected-resource-detail">
          <div className="section-header reservations-detail-header">
            <div>
              <div className="reservations-detail-badges">
                <span className="mono-code small-text text-muted">{selectedResource.code}</span>
                <span className={`badge ${RESOURCE_STATUS_BADGE[selectedResource.status]}`}>
                  {t(RESOURCE_STATUS_KEYS[selectedResource.status])}
                </span>
              </div>
              <h3 className="reservations-detail-title">{selectedResource.name}</h3>
            </div>
            <div className="section-actions reservations-actions">
              {canWrite && (
                <>
                  <select
                    aria-label={t('resources.detail.statusSelectAria')}
                    className="ui-select ui-input-sm reservations-select-auto"
                    value={selectedResource.status}
                    onChange={(e) =>
                      void handleStatusChange(
                        selectedResource,
                        e.target.value as BookableResourceStatus
                      )
                    }
                  >
                    {(
                      Object.entries(RESOURCE_STATUS_KEYS) as Array<
                        [BookableResourceStatus, TranslationKey]
                      >
                    ).map(([k, labelKey]) => (
                      <option key={k} value={k}>
                        {t(labelKey)}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    className="btn-secondary btn-sm"
                    data-testid="resource-single-reserve-btn"
                    disabled={selectedResource.status !== 'available'}
                    onClick={() => setSingleReserveOpen(true)}
                  >
                    {t('resources.detail.singleReserveBtn')}
                  </button>
                  <button
                    type="button"
                    className="btn-primary btn-sm"
                    data-testid="resource-recurring-reserve-btn"
                    disabled={selectedResource.status !== 'available'}
                    onClick={() => setRecurringOpen(true)}
                  >
                    {t('resources.detail.recurringReserveBtn')}
                  </button>
                  {isLabAdmin && (
                    <>
                      <button
                        type="button"
                        className="secondary-btn"
                        data-testid="resource-edit-btn"
                        onClick={() => {
                          setEditForm({
                            name: selectedResource.name,
                            capacity: selectedResource.capacity !== null ? String(selectedResource.capacity) : '',
                            status: selectedResource.status,
                            bookingNotes: selectedResource.bookingNotes ?? '',
                            isActive: selectedResource.isActive,
                          });
                          setEditDrawerOpen(true);
                        }}
                      >
                        {t('adminCrud.actions.edit')}
                      </button>
                      <button
                        type="button"
                        className="ui-btn-danger"
                        data-testid="resource-delete-btn"
                        onClick={() =>
                          setDeleteTarget({
                            kind: 'resource',
                            id: selectedResource.id,
                            label: `${selectedResource.code} — ${selectedResource.name}`,
                            isActive: selectedResource.isActive,
                          })
                        }
                      >
                        {t('adminCrud.actions.delete')}
                      </button>
                    </>
                  )}
                </>
              )}
              <button
                type="button"
                className="btn-secondary btn-sm"
                data-testid="resource-single-ics-btn"
                onClick={() => void handleExportIcs(true)}
              >
                {t('resources.detail.exportResourceIcsBtn')}
              </button>
            </div>
          </div>

          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th className="tabular-nums">{t('resources.resTable.timeRange')}</th>
                  <th>{t('resources.resTable.titlePurpose')}</th>
                  <th>{t('resources.resTable.reservedBy')}</th>
                  <th>{t('resources.resTable.series')}</th>
                  <th>{t('resources.resTable.status')}</th>
                  <th className="col-actions">{t('resources.resTable.actions')}</th>
                </tr>
              </thead>
              <tbody>
                {loadingReservations ? (
                  <tr>
                    <td colSpan={6} className="empty-state">
                      {t('resources.resTable.loading')}
                    </td>
                  </tr>
                ) : reservations.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="empty-state">
                      {t('resources.resTable.empty')}
                    </td>
                  </tr>
                ) : (
                  reservations.map((resItem) => (
                    <tr key={resItem.id}>
                      <td className="mono-code tabular-nums small-text">
                        {formatDate(resItem.startsAt, DATE_TIME_OPTIONS)} →{' '}
                        {formatDate(resItem.endsAt, DATE_TIME_OPTIONS)}
                      </td>
                      <td className="reservations-cell-text">
                        <strong>{resItem.title}</strong>
                        <div className="small-text text-muted">{resItem.purpose}</div>
                      </td>
                      <td className="small-text">{resItem.reservedByName}</td>
                      <td>
                        {resItem.seriesId ? (
                          <span className="badge badge-info">
                            {t('resources.resTable.seriesRecurring')}
                          </span>
                        ) : (
                          <span className="small-text text-muted">
                            {t('resources.resTable.seriesSingle')}
                          </span>
                        )}
                      </td>
                      <td>
                        <span
                          className={`badge ${
                            resItem.status === 'confirmed'
                              ? 'badge-success'
                              : resItem.status === 'cancelled'
                                ? 'badge-neutral'
                                : 'badge-info'
                          }`}
                        >
                          {resItem.status === 'confirmed'
                            ? t('resources.bookingStatus.confirmed')
                            : resItem.status === 'cancelled'
                              ? t('resources.bookingStatus.cancelled')
                              : t('resources.bookingStatus.completed')}
                        </span>
                      </td>
                      <td className="col-actions">
                        <div className="sample-row-actions">
                          {canWrite && resItem.status === 'confirmed' && (
                            <button
                              type="button"
                              className="btn-secondary btn-sm"
                              onClick={() => void handleCancelReservation(resItem.id)}
                            >
                              {t('resources.resTable.cancelBtn')}
                            </button>
                          )}
                          {isLabAdmin && (
                            <button
                              type="button"
                              className="ui-btn-danger"
                              data-testid={`resource-reservation-delete-${resItem.id}`}
                              onClick={() =>
                                setDeleteTarget({
                                  kind: 'reservation',
                                  id: resItem.id,
                                  label: resItem.title,
                                })
                              }
                            >
                              {t('adminCrud.actions.delete')}
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Create Bookable Resource Drawer */}
      <Drawer
        open={createDrawerOpen}
        onClose={() => setCreateDrawerOpen(false)}
        size="md"
        title={t('resources.createDrawer.title')}
        subtitle={t('resources.createDrawer.subtitle')}
        footer={
          <div className="ui-action-row-end">
            <button
              type="button"
              className="btn-secondary"
              onClick={() => setCreateDrawerOpen(false)}
            >
              {t('common.cancel')}
            </button>
            <button
              type="submit"
              form="create-resource-form"
              className="btn-primary"
              data-testid="create-resource-submit-btn"
              disabled={savingResource}
            >
              {savingResource ? t('common.saving') : t('resources.createDrawer.submitBtn')}
            </button>
          </div>
        }
      >
        <form
          id="create-resource-form"
          onSubmit={(e) => void handleCreateResource(e)}
          className="section-stack"
        >
          <div className="form-grid-2">
            <label className="form-field">
              <span>{t('resources.createDrawer.codeLabel')}</span>
              <input
                type="text"
                required
                className="ui-input"
                data-testid="resource-code-input"
                placeholder={t('resources.createDrawer.codePlaceholder')}
                value={resourceForm.code}
                onChange={(e) => setResourceForm({ ...resourceForm, code: e.target.value })}
              />
            </label>
            <label className="form-field">
              <span>{t('resources.createDrawer.typeLabel')}</span>
              <select
                className="ui-select"
                data-testid="resource-type-select"
                value={resourceForm.resourceType}
                onChange={(e) =>
                  setResourceForm({
                    ...resourceForm,
                    resourceType: e.target.value as BookableResourceType,
                  })
                }
              >
                {(
                  Object.entries(RESOURCE_TYPE_KEYS) as Array<
                    [BookableResourceType, TranslationKey]
                  >
                ).map(([k, labelKey]) => (
                  <option key={k} value={k}>
                    {t(labelKey)}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <label className="form-field">
            <span>{t('resources.createDrawer.nameLabel')}</span>
            <input
              type="text"
              required
              className="ui-input"
              data-testid="resource-name-input"
              placeholder={t('resources.createDrawer.namePlaceholder')}
              value={resourceForm.name}
              onChange={(e) => setResourceForm({ ...resourceForm, name: e.target.value })}
            />
          </label>

          <div className="form-grid-2">
            <label className="form-field">
              <span>{t('resources.createDrawer.capacityLabel')}</span>
              <input
                type="number"
                min={1}
                className="ui-input"
                value={resourceForm.capacity}
                onChange={(e) => setResourceForm({ ...resourceForm, capacity: e.target.value })}
              />
            </label>
            <label className="form-field">
              <span>{t('resources.createDrawer.statusLabel')}</span>
              <select
                className="ui-select"
                value={resourceForm.status}
                onChange={(e) =>
                  setResourceForm({
                    ...resourceForm,
                    status: e.target.value as BookableResourceStatus,
                  })
                }
              >
                {(
                  Object.entries(RESOURCE_STATUS_KEYS) as Array<
                    [BookableResourceStatus, TranslationKey]
                  >
                ).map(([k, labelKey]) => (
                  <option key={k} value={k}>
                    {t(labelKey)}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <div className="form-grid-2">
            <label className="form-field">
              <span>{t('resources.createDrawer.locationLabel')}</span>
              <select
                className="ui-select"
                value={resourceForm.locationId}
                onChange={(e) => setResourceForm({ ...resourceForm, locationId: e.target.value })}
              >
                <option value="">{t('resources.createDrawer.notSelected')}</option>
                {locations.map((loc) => (
                  <option key={loc.id} value={loc.id}>
                    {loc.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="form-field">
              <span>{t('resources.createDrawer.equipmentLabel')}</span>
              <select
                className="ui-select"
                value={resourceForm.equipmentId}
                onChange={(e) => setResourceForm({ ...resourceForm, equipmentId: e.target.value })}
              >
                <option value="">{t('resources.createDrawer.notSelected')}</option>
                {equipmentList.map((eq) => (
                  <option key={eq.id} value={eq.id}>
                    {eq.equipmentCode} — {eq.name}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <label className="form-field">
            <span>{t('resources.createDrawer.bookingNotesLabel')}</span>
            <textarea
              rows={2}
              className="ui-textarea"
              placeholder={t('resources.createDrawer.bookingNotesPlaceholder')}
              value={resourceForm.bookingNotes}
              onChange={(e) => setResourceForm({ ...resourceForm, bookingNotes: e.target.value })}
            />
          </label>
        </form>
      </Drawer>

      {/* Single Resource Reservation Drawer */}
      <Drawer
        open={singleReserveOpen && Boolean(selectedResource)}
        onClose={() => setSingleReserveOpen(false)}
        size="md"
        title={t('resources.singleDrawer.title')}
        subtitle={selectedResource ? `${selectedResource.code} — ${selectedResource.name}` : undefined}
        footer={
          <div className="ui-action-row-end">
            <button
              type="button"
              className="btn-secondary"
              onClick={() => setSingleReserveOpen(false)}
            >
              {t('common.cancel')}
            </button>
            <button
              type="submit"
              form="single-resource-reservation-form"
              className="btn-primary"
              disabled={savingSingle}
            >
              {savingSingle ? t('common.saving') : t('resources.singleDrawer.submitBtn')}
            </button>
          </div>
        }
      >
        <form
          id="single-resource-reservation-form"
          onSubmit={(e) => void handleCreateSingleReservation(e)}
          className="section-stack"
        >
          <label className="form-field">
            <span>{t('resources.form.titleLabel')}</span>
            <input
              type="text"
              required
              className="ui-input"
              value={singleForm.title}
              onChange={(e) => setSingleForm({ ...singleForm, title: e.target.value })}
            />
          </label>
          <label className="form-field">
            <span>{t('resources.form.purposeLabel')}</span>
            <textarea
              rows={2}
              required
              className="ui-textarea"
              value={singleForm.purpose}
              onChange={(e) => setSingleForm({ ...singleForm, purpose: e.target.value })}
            />
          </label>
          <div className="form-grid-2">
            <label className="form-field">
              <span>{t('resources.singleDrawer.startLabel')}</span>
              <input
                type="datetime-local"
                required
                className="ui-input"
                value={singleForm.startsAt}
                onChange={(e) => setSingleForm({ ...singleForm, startsAt: e.target.value })}
              />
            </label>
            <label className="form-field">
              <span>{t('resources.singleDrawer.endLabel')}</span>
              <input
                type="datetime-local"
                required
                className="ui-input"
                value={singleForm.endsAt}
                onChange={(e) => setSingleForm({ ...singleForm, endsAt: e.target.value })}
              />
            </label>
          </div>
          <label className="form-field">
            <span>{t('resources.singleDrawer.projectLabel')}</span>
            <select
              className="ui-select"
              value={singleForm.projectId}
              onChange={(e) => setSingleForm({ ...singleForm, projectId: e.target.value })}
            >
              <option value="">{t('resources.form.noProjectSelected')}</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.code} — {p.title}
                </option>
              ))}
            </select>
          </label>
          <label className="form-field">
            <span>{t('resources.form.notesLabel')}</span>
            <textarea
              rows={2}
              className="ui-textarea"
              value={singleForm.notes}
              onChange={(e) => setSingleForm({ ...singleForm, notes: e.target.value })}
            />
          </label>
        </form>
      </Drawer>

      {/* Recurring Resource Reservation Drawer */}
      {selectedResource && (
        <RecurringReservationDrawer
          open={recurringOpen}
          onClose={() => setRecurringOpen(false)}
          targetType="resource"
          targetId={selectedResource.id}
          targetLabel={`${selectedResource.code} — ${selectedResource.name}`}
          projects={projects}
          onCreated={async ({ createdCount, skippedCount }) => {
            setNotice(
              skippedCount > 0
                ? t('resources.msg.recurringCreatedWithSkipped', { createdCount, skippedCount })
                : t('resources.msg.recurringCreated', { createdCount })
            );
            await loadReservations(selectedResource.id);
            await loadResources();
          }}
        />
      )}
      <Drawer
        open={editDrawerOpen}
        onClose={() => setEditDrawerOpen(false)}
        title={t('adminCrud.editDrawer.title')}
        subtitle={t('adminCrud.editDrawer.subtitle')}
        footer={
          <div className="drawer-footer-actions">
            <button
              type="button"
              className="secondary-btn"
              onClick={() => setEditDrawerOpen(false)}
              disabled={editSaving}
            >
              {t('adminCrud.actions.cancel')}
            </button>
            <button
              type="button"
              className="primary-btn"
              data-testid="resource-edit-save-btn"
              disabled={editSaving || !selectedResource || !editForm.name.trim()}
              onClick={async () => {
                if (!selectedResource) return;
                setEditSaving(true);
                setError(null);
                try {
                  await updateBookableResourceApi(selectedResource.id, {
                    name: editForm.name.trim(),
                    capacity: editForm.capacity.trim() ? Number(editForm.capacity) : null,
                    status: editForm.status,
                    bookingNotes: editForm.bookingNotes.trim() || null,
                    isActive: editForm.isActive,
                  });
                  setNotice(t('adminCrud.feedback.updated', { label: selectedResource.code }));
                  setEditDrawerOpen(false);
                  await loadResources();
                } catch (err) {
                  setError(err instanceof Error ? err.message : t('api.error.requestFailed'));
                } finally {
                  setEditSaving(false);
                }
              }}
            >
              {editSaving ? t('adminCrud.actions.saving') : t('adminCrud.actions.save')}
            </button>
          </div>
        }
      >
        <div className="phase2-drawer-body">
          <label className="field-label">
            <span>{t('adminCrud.fields.name')}</span>
            <input
              type="text"
              className="ui-input"
              value={editForm.name}
              onChange={(e) => setEditForm((prev) => ({ ...prev, name: e.target.value }))}
            />
          </label>
          <label className="field-label">
            <span>{t('adminCrud.fields.status')}</span>
            <select
              className="ui-select"
              value={editForm.status}
              onChange={(e) => setEditForm((prev) => ({ ...prev, status: e.target.value as BookableResourceStatus }))}
            >
              {(Object.entries(RESOURCE_STATUS_KEYS) as Array<[BookableResourceStatus, TranslationKey]>).map(([k, labelKey]) => (
                <option key={k} value={k}>
                  {t(labelKey)}
                </option>
              ))}
            </select>
          </label>
          <label className="field-label">
            <span>{t('adminCrud.fields.notes')}</span>
            <textarea
              className="ui-textarea"
              rows={3}
              value={editForm.bookingNotes}
              onChange={(e) => setEditForm((prev) => ({ ...prev, bookingNotes: e.target.value }))}
            />
          </label>
          <label className="checkbox-inline">
            <input
              type="checkbox"
              checked={editForm.isActive}
              onChange={(e) => setEditForm((prev) => ({ ...prev, isActive: e.target.checked }))}
            />
            <span>{t('adminCrud.actions.activate')}</span>
          </label>
        </div>
      </Drawer>

      <AdminDeleteConfirmDrawer
        open={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        itemLabel={deleteTarget?.label ?? ''}
        testIdPrefix="resource"
        onConfirmDelete={async (force) => {
          if (!deleteTarget) return;
          if (deleteTarget.kind === 'resource') {
            await deleteBookableResourceApi(deleteTarget.id, force);
            setNotice(t('adminCrud.feedback.deleted', { label: deleteTarget.label }));
            setSelectedResource(null);
            await loadResources();
          } else {
            await deleteResourceReservationApi(deleteTarget.id);
            setNotice(t('adminCrud.feedback.deleted', { label: deleteTarget.label }));
            if (selectedResource) await loadReservations(selectedResource.id);
          }
        }}
        onArchiveInstead={
          deleteTarget?.kind === 'resource' && deleteTarget.isActive
            ? async () => {
                await updateBookableResourceApi(deleteTarget.id, { isActive: false });
                setNotice(t('adminCrud.feedback.archived', { label: deleteTarget.label }));
                await loadResources();
              }
            : undefined
        }
      />
    </div>
  );
};
