import React, { useEffect, useState } from 'react';
import { ApiClientError } from '../../api/client.js';
import { useI18n } from '../../i18n/I18nContext.js';
import { Drawer } from './Drawer.js';

export interface DeleteDependencyDetails {
  totalDependencies?: number;
  dependencies?: Record<string, number>;
  canForceDelete?: boolean;
  canArchive?: boolean;
  signed?: boolean;
}

export interface AdminDeleteConfirmDrawerProps {
  open: boolean;
  onClose: () => void;
  itemLabel: string;
  testIdPrefix: string;
  onConfirmDelete: (force: boolean) => Promise<void>;
  onArchiveInstead?: (() => Promise<void>) | undefined;
}

function parseDependencyDetails(details: unknown): DeleteDependencyDetails | null {
  if (!details || typeof details !== 'object') {
    return null;
  }
  return details as DeleteDependencyDetails;
}

export const AdminDeleteConfirmDrawer: React.FC<AdminDeleteConfirmDrawerProps> = ({
  open,
  onClose,
  itemLabel,
  testIdPrefix,
  onConfirmDelete,
  onArchiveInstead,
}) => {
  const { t } = useI18n();
  const [submitting, setSubmitting] = useState(false);
  const [archiving, setArchiving] = useState(false);
  const [conflictMessage, setConflictMessage] = useState<string | null>(null);
  const [conflictDetails, setConflictDetails] = useState<DeleteDependencyDetails | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setSubmitting(false);
      setArchiving(false);
      setConflictMessage(null);
      setConflictDetails(null);
      setErrorMessage(null);
    }
  }, [open, itemLabel]);

  const handleDelete = async (force: boolean) => {
    setSubmitting(true);
    setErrorMessage(null);
    try {
      await onConfirmDelete(force);
      onClose();
    } catch (err) {
      if (err instanceof ApiClientError && err.statusCode === 409) {
        setConflictMessage(err.message);
        setConflictDetails(parseDependencyDetails(err.details));
      } else {
        setErrorMessage(err instanceof Error ? err.message : t('api.error.requestFailed'));
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleArchiveInstead = async () => {
    if (!onArchiveInstead) return;
    setArchiving(true);
    setErrorMessage(null);
    try {
      await onArchiveInstead();
      onClose();
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : t('api.error.requestFailed'));
    } finally {
      setArchiving(false);
    }
  };

  const hasConflict = Boolean(conflictMessage);
  const canForceDelete = conflictDetails?.canForceDelete !== false;
  const canArchive =
    Boolean(onArchiveInstead) && conflictDetails?.canArchive !== false;
  const dependencyEntries = conflictDetails?.dependencies
    ? Object.entries(conflictDetails.dependencies).filter(([, count]) => count > 0)
    : [];
  const totalDependencies =
    conflictDetails?.totalDependencies ??
    dependencyEntries.reduce((sum, [, count]) => sum + count, 0);

  return (
    <Drawer
      open={open}
      onClose={onClose}
      title={t('adminCrud.deleteDrawer.title')}
      subtitle={t('adminCrud.deleteDrawer.subtitle')}
      footer={
        <div className="drawer-footer-actions">
          <button
            type="button"
            className="secondary-btn"
            data-testid={`${testIdPrefix}-delete-cancel-btn`}
            disabled={submitting || archiving}
            onClick={onClose}
          >
            {t('adminCrud.actions.cancel')}
          </button>

          {hasConflict && canArchive && (
            <button
              type="button"
              className="secondary-btn"
              data-testid={`${testIdPrefix}-archive-instead-btn`}
              disabled={submitting || archiving}
              onClick={() => void handleArchiveInstead()}
            >
              {archiving
                ? t('adminCrud.actions.archiving')
                : t('adminCrud.actions.archiveInstead')}
            </button>
          )}

          {!hasConflict ? (
            <button
              type="button"
              className="ui-btn-danger"
              data-testid={`${testIdPrefix}-delete-confirm-btn`}
              disabled={submitting || archiving}
              onClick={() => void handleDelete(false)}
            >
              {submitting
                ? t('adminCrud.actions.deleting')
                : t('adminCrud.actions.confirmDelete')}
            </button>
          ) : (
            canForceDelete && (
              <button
                type="button"
                className="ui-btn-danger"
                data-testid={`${testIdPrefix}-force-delete-btn`}
                disabled={submitting || archiving}
                onClick={() => void handleDelete(true)}
              >
                {submitting
                  ? t('adminCrud.actions.deleting')
                  : t('adminCrud.actions.forceDelete')}
              </button>
            )
          )}
        </div>
      }
    >
      <div className="phase2-drawer-body">
        <p>{t('adminCrud.deleteDrawer.confirmPrompt', { label: itemLabel })}</p>

        {hasConflict && (
          <div
            className="warning-banner"
            role="alert"
            data-testid={`${testIdPrefix}-delete-conflict-banner`}
          >
            <p>{conflictMessage}</p>
            {totalDependencies > 0 && (
              <p>
                <strong>
                  {t('adminCrud.deleteDrawer.dependencyCount', { count: totalDependencies })}
                </strong>
                {dependencyEntries.length > 0
                  ? ` (${dependencyEntries.map(([k, v]) => `${k}: ${v}`).join(', ')})`
                  : ''}
              </p>
            )}
            {!canForceDelete && (
              <p>{t('adminCrud.deleteDrawer.signedBlockedNote')}</p>
            )}
          </div>
        )}

        {errorMessage && (
          <div className="error-banner" role="alert">
            {errorMessage}
          </div>
        )}
      </div>
    </Drawer>
  );
};
