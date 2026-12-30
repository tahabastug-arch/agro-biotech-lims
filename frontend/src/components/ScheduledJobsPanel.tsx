import React, { useCallback, useEffect, useState } from 'react';
import {
  buildApiUrl,
  createScheduledJobApi,
  fetchScheduledJobRunsApi,
  fetchScheduledJobsApi,
  runScheduledJobNowApi,
  updateScheduledJobApi,
} from '../api/client.js';
import type {
  ScheduledJobItem,
  ScheduledJobRunItem,
  ScheduledJobType,
  ScheduledJobTypeOption,
  ScheduleIntervalUnit,
} from '../types/api.js';
import { useI18n } from '../i18n/index.js';
import type { trOpsIntegrations } from '../i18n/locales/tr/opsIntegrations.js';
import { Drawer } from './ui/Drawer.js';

export interface ScheduledJobsPanelProps {
  labId: string;
  canManage: boolean;
}

type OpsIntegrationsKey = keyof typeof trOpsIntegrations;

const INTERVAL_KEYS: Record<ScheduleIntervalUnit, OpsIntegrationsKey> = {
  hourly: 'scheduler.interval.hourly',
  daily: 'scheduler.interval.daily',
  weekly: 'scheduler.interval.weekly',
  monthly: 'scheduler.interval.monthly',
};

const DATE_TIME_OPTIONS: Intl.DateTimeFormatOptions = {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
};

export const ScheduledJobsPanel: React.FC<ScheduledJobsPanelProps> = ({ labId, canManage }) => {
  const { t, formatDate } = useI18n();
  const [jobs, setJobs] = useState<ScheduledJobItem[]>([]);
  const [jobTypes, setJobTypes] = useState<ScheduledJobTypeOption[]>([]);
  const [selectedJobId, setSelectedJobId] = useState<string | null>(null);
  const [runs, setRuns] = useState<ScheduledJobRunItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [runningJobId, setRunningJobId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Create Drawer State
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [jobType, setJobType] = useState<ScheduledJobType>('alert_digest');
  const [intervalUnit, setIntervalUnit] = useState<ScheduleIntervalUnit>('daily');
  const [intervalValue, setIntervalValue] = useState('1');
  const [runHourUtc, setRunHourUtc] = useState('8');
  const [runDayOfWeek, setRunDayOfWeek] = useState('1');
  const [isActive, setIsActive] = useState(false);

  const loadJobs = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetchScheduledJobsApi();
      setJobs(res.items);
      setJobTypes(res.jobTypes);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('scheduler.error.loadFailed'));
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    void loadJobs();
  }, [labId, loadJobs]);

  async function loadRuns(jobId: string) {
    setSelectedJobId(jobId);
    try {
      const res = await fetchScheduledJobRunsApi(jobId);
      setRuns(res.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('scheduler.error.runsLoadFailed'));
    }
  }

  async function handleCreateJob(e?: React.FormEvent) {
    e?.preventDefault();
    if (code.trim().length < 2 || name.trim().length < 2) {
      setError(t('scheduler.error.codeNameMinLength'));
      return;
    }
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const res = await createScheduledJobApi({
        code: code.trim(),
        name: name.trim(),
        jobType,
        intervalUnit,
        intervalValue: Math.max(1, Number.parseInt(intervalValue, 10) || 1),
        runHourUtc: Math.max(0, Math.min(23, Number.parseInt(runHourUtc, 10) || 8)),
        runDayOfWeek:
          intervalUnit === 'weekly' ? Math.max(0, Math.min(6, Number.parseInt(runDayOfWeek, 10) || 1)) : null,
        isActive,
      });
      setDrawerOpen(false);
      setCode('');
      setName('');
      setIsActive(false);
      setNotice(t('scheduler.notice.created', { name: res.job.name }));
      await loadJobs();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('scheduler.error.createFailed'));
    } finally {
      setSaving(false);
    }
  }

  async function handleToggleActive(job: ScheduledJobItem) {
    setError(null);
    try {
      await updateScheduledJobApi(job.id, { isActive: !job.isActive });
      setNotice(
        !job.isActive
          ? t('scheduler.notice.enabled', { name: job.name })
          : t('scheduler.notice.paused', { name: job.name })
      );
      await loadJobs();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('scheduler.error.updateFailed'));
    }
  }

  async function handleRunNow(job: ScheduledJobItem) {
    setRunningJobId(job.id);
    setError(null);
    setNotice(null);
    try {
      const res = await runScheduledJobNowApi(job.id);
      setNotice(
        t('scheduler.notice.ran', {
          name: job.name,
          status:
            res.run.status === 'success'
              ? t('scheduler.runStatus.success')
              : t('scheduler.runStatus.failed'),
        })
      );
      await loadJobs();
      await loadRuns(job.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('scheduler.error.runFailed'));
    } finally {
      setRunningJobId(null);
    }
  }

  return (
    <div className="jobs-panel" data-testid="scheduled-jobs-panel">
      {error && <div className="error-banner" role="alert">{error}</div>}
      {notice && <div className="ui-notice-success" role="status">{notice}</div>}

      <section className="panel jobs-panel-card">
        <div className="section-header jobs-panel-header">
          <div>
            <h3 className="jobs-panel-title">{t('scheduler.title')}</h3>
            <p className="section-subtitle">{t('scheduler.subtitle')}</p>
          </div>
          {canManage && (
            <div className="section-actions">
              <button
                type="button"
                className="btn-primary"
                data-testid="open-create-scheduled-job-drawer-btn"
                onClick={() => {
                  setError(null);
                  setDrawerOpen(true);
                }}
              >
                {t('scheduler.newBtn')}
              </button>
            </div>
          )}
        </div>

        {loading ? (
          <p className="muted-text">{t('scheduler.loading')}</p>
        ) : jobs.length === 0 ? (
          <p className="muted-text" data-testid="scheduled-jobs-empty-state">
            {t('scheduler.empty')}
          </p>
        ) : (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>{t('scheduler.table.codeName')}</th>
                  <th>{t('scheduler.table.jobType')}</th>
                  <th>{t('scheduler.table.schedule')}</th>
                  <th>{t('scheduler.table.status')}</th>
                  <th className="col-numeric">{t('scheduler.table.lastNextRun')}</th>
                  <th className="col-actions">{t('scheduler.table.actions')}</th>
                </tr>
              </thead>
              <tbody>
                {jobs.map((job) => {
                  const typeLabel =
                    jobTypes.find((jt) => jt.key === job.jobType)?.label ?? job.jobType;
                  return (
                    <tr key={job.id} data-testid={`scheduled-job-row-${job.id}`}>
                      <td>
                        <strong>{job.name}</strong>
                        <div className="muted-text"><code className="mono-code">{job.code}</code></div>
                      </td>
                      <td>{typeLabel}</td>
                      <td>
                        {t('scheduler.table.scheduleSummary', {
                          value: job.intervalValue,
                          unit: t(INTERVAL_KEYS[job.intervalUnit]),
                          hour: String(job.runHourUtc).padStart(2, '0'),
                        })}
                      </td>
                      <td>
                        <div className="jobs-panel-badges">
                          <span className={`badge ${job.isActive ? 'badge-success' : ''}`}>
                            {job.isActive ? t('scheduler.status.active') : t('scheduler.status.inactive')}
                          </span>
                          <span
                            className={`badge ${
                              job.lastStatus === 'success'
                                ? 'badge-success'
                                : job.lastStatus === 'failed'
                                  ? 'badge-danger'
                                  : ''
                            }`}
                          >
                            {job.lastStatus === 'success'
                              ? t('scheduler.lastStatus.success')
                              : job.lastStatus === 'failed'
                                ? t('scheduler.lastStatus.failed')
                                : t('scheduler.lastStatus.idle')}
                          </span>
                        </div>
                      </td>
                      <td className="col-numeric jobs-panel-times">
                        <div>
                          {t('scheduler.table.lastRunPrefix', {
                            time: job.lastRunAt ? formatDate(job.lastRunAt, DATE_TIME_OPTIONS) : '—',
                          })}
                        </div>
                        <div className="muted-text">
                          {t('scheduler.table.nextRunPrefix', {
                            time: job.nextRunAt ? formatDate(job.nextRunAt, DATE_TIME_OPTIONS) : '—',
                          })}
                        </div>
                      </td>
                      <td className="col-actions">
                        <div className="jobs-panel-row-actions">
                          {canManage && (
                            <>
                              <button
                                type="button"
                                className="btn-secondary"
                                data-testid={`toggle-scheduled-job-btn-${job.id}`}
                                onClick={() => void handleToggleActive(job)}
                              >
                                {job.isActive ? t('scheduler.action.pause') : t('scheduler.action.enable')}
                              </button>
                              <button
                                type="button"
                                className="btn-primary"
                                data-testid={`run-now-scheduled-job-btn-${job.id}`}
                                disabled={runningJobId === job.id}
                                onClick={() => void handleRunNow(job)}
                              >
                                {runningJobId === job.id
                                  ? t('scheduler.action.running')
                                  : t('scheduler.action.runNow')}
                              </button>
                            </>
                          )}
                          <button
                            type="button"
                            className="btn-secondary"
                            data-testid={`history-scheduled-job-btn-${job.id}`}
                            onClick={() => void loadRuns(job.id)}
                          >
                            {t('scheduler.action.history')}
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Run History Card */}
      {selectedJobId && (
        <section className="panel jobs-panel-card" data-testid="scheduled-job-runs-card">
          <h4 className="jobs-panel-subtitle">{t('scheduler.runs.title')}</h4>
          {runs.length === 0 ? (
            <p className="muted-text">{t('scheduler.runs.empty')}</p>
          ) : (
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th className="col-numeric">{t('scheduler.runs.table.startedAt')}</th>
                    <th>{t('scheduler.runs.table.status')}</th>
                    <th>{t('scheduler.runs.table.summary')}</th>
                    <th className="col-actions">{t('scheduler.runs.table.generatedPdf')}</th>
                  </tr>
                </thead>
                <tbody>
                  {runs.map((run) => (
                    <tr key={run.id} data-testid={`scheduled-run-row-${run.id}`}>
                      <td className="col-numeric">{formatDate(run.startedAt, DATE_TIME_OPTIONS)}</td>
                      <td>
                        <span
                          className={`badge ${
                            run.status === 'success'
                              ? 'badge-success'
                              : run.status === 'failed'
                                ? 'badge-danger'
                                : ''
                          }`}
                        >
                          {run.status === 'success'
                            ? t('scheduler.runStatus.success')
                            : run.status === 'failed'
                              ? t('scheduler.runStatus.failed')
                              : t('scheduler.runStatus.running')}
                        </span>
                      </td>
                      <td>
                        {run.errorMessage ? (
                          <span className="error-text">{run.errorMessage}</span>
                        ) : (
                          <code className="mono-code jobs-panel-summary-code">{JSON.stringify(run.summary)}</code>
                        )}
                      </td>
                      <td className="col-actions">
                        {run.generatedFileId ? (
                          <a
                            href={buildApiUrl(`/ops/files/${encodeURIComponent(run.generatedFileId)}/download`)}
                            target="_blank"
                            rel="noreferrer"
                            className="btn-secondary jobs-panel-download-link"
                            data-testid={`download-scheduled-pdf-${run.id}`}
                          >
                            {t('scheduler.runs.downloadPdf', {
                              filename: run.generatedFilename ?? t('scheduler.runs.defaultFilename'),
                            })}
                          </a>
                        ) : (
                          '—'
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {/* Create Scheduled Job Drawer with fixed footer */}
      <Drawer
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        title={t('scheduler.drawer.title')}
        subtitle={t('scheduler.drawer.subtitle')}
        footer={
          <>
            <button type="button" className="btn-secondary" onClick={() => setDrawerOpen(false)}>
              {t('scheduler.drawer.cancel')}
            </button>
            <button
              type="button"
              className="btn-primary"
              data-testid="submit-create-scheduled-job-btn"
              disabled={saving}
              onClick={() => void handleCreateJob()}
            >
              {saving ? t('scheduler.drawer.saving') : t('scheduler.drawer.submit')}
            </button>
          </>
        }
      >
        <form onSubmit={(e) => void handleCreateJob(e)} className="jobs-panel-drawer-form">
          <label>
            {t('scheduler.form.codeLabel')}
            <input
              type="text"
              required
              data-testid="scheduled-job-code-input"
              placeholder={t('scheduler.form.codePlaceholder')}
              value={code}
              onChange={(e) => setCode(e.target.value)}
            />
          </label>

          <label>
            {t('scheduler.form.nameLabel')}
            <input
              type="text"
              required
              data-testid="scheduled-job-name-input"
              placeholder={t('scheduler.form.namePlaceholder')}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </label>

          <label>
            {t('scheduler.form.typeLabel')}
            <select
              data-testid="scheduled-job-type-select"
              value={jobType}
              onChange={(e) => setJobType(e.target.value as ScheduledJobType)}
            >
              {(jobTypes.length > 0
                ? jobTypes
                : [
                    { key: 'alert_digest', label: t('scheduler.jobType.alert_digest'), description: '' },
                    { key: 'qms_summary_report', label: t('scheduler.jobType.qms_summary_report'), description: '' },
                    { key: 'inventory_expiry_report', label: t('scheduler.jobType.inventory_expiry_report'), description: '' },
                    { key: 'calibration_due_report', label: t('scheduler.jobType.calibration_due_report'), description: '' },
                  ]
              ).map((opt) => (
                <option key={opt.key} value={opt.key}>
                  {opt.label}
                </option>
              ))}
            </select>
          </label>

          <div className="jobs-panel-drawer-grid">
            <label>
              {t('scheduler.form.intervalUnitLabel')}
              <select
                value={intervalUnit}
                onChange={(e) => setIntervalUnit(e.target.value as ScheduleIntervalUnit)}
              >
                <option value="hourly">{t('scheduler.interval.hourly')}</option>
                <option value="daily">{t('scheduler.interval.daily')}</option>
                <option value="weekly">{t('scheduler.interval.weekly')}</option>
                <option value="monthly">{t('scheduler.interval.monthly')}</option>
              </select>
            </label>
            <label>
              {t('scheduler.form.intervalValueLabel')}
              <input
                type="number"
                min={1}
                max={365}
                value={intervalValue}
                onChange={(e) => setIntervalValue(e.target.value)}
              />
            </label>
          </div>

          <div className="jobs-panel-drawer-grid">
            <label>
              {t('scheduler.form.runHourUtcLabel')}
              <input
                type="number"
                min={0}
                max={23}
                value={runHourUtc}
                onChange={(e) => setRunHourUtc(e.target.value)}
              />
            </label>
            {intervalUnit === 'weekly' && (
              <label>
                {t('scheduler.form.runDayOfWeekLabel')}
                <input
                  type="number"
                  min={0}
                  max={6}
                  value={runDayOfWeek}
                  onChange={(e) => setRunDayOfWeek(e.target.value)}
                />
              </label>
            )}
          </div>

          <label className="jobs-panel-check-label">
            <input
              type="checkbox"
              checked={isActive}
              onChange={(e) => setIsActive(e.target.checked)}
            />
            <span>{t('scheduler.form.activateLabel')}</span>
          </label>
        </form>
      </Drawer>
    </div>
  );
};
