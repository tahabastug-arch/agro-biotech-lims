-- ============================================================================
-- Migration 015: Quality Management System (Y11)
-- ============================================================================
-- Adds:
--   1. quality_events & quality_event_status_history
--   2. quality_risk_assessments (immutable versioned risk scoring)
--   3. quality_root_cause_analyses (immutable once completed)
--   4. quality_capa_actions & quality_capa_history
--   5. quality_change_controls & quality_change_control_history (approval guard)
--   6. quality_internal_audits & quality_audit_findings (immutable once completed)
--   7. controlled_documents & controlled_document_versions (immutable once approved/effective)
--   8. quality_notifications & quality_report_exports
--
-- Security:
--   - ENABLE + FORCE ROW LEVEL SECURITY on all 14 Y11 tables
--   - owner_admin_policy + lab_isolation_policy using app_current_lab_id()
--   - Least-privilege grants for lims_app (NO DELETE, NO TRUNCATE)
--   - Immutability triggers on histories, completed RCAs/audits, approved doc versions
-- ============================================================================

-- ============================================================================
-- 1. Quality Events & Status History
-- ============================================================================

CREATE TABLE public.quality_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  event_code varchar(64) NOT NULL CHECK (
    event_code = pg_catalog.btrim(event_code)
    AND pg_catalog.char_length(event_code) BETWEEN 2 AND 64
  ),
  project_id uuid NULL,
  event_type varchar(48) NOT NULL CHECK (
    event_type IN (
      'nonconformity',
      'deviation',
      'incident',
      'contamination',
      'equipment_failure',
      'storage_excursion',
      'documentation_error',
      'data_integrity_issue',
      'other'
    )
  ),
  title varchar(240) NOT NULL,
  description text NOT NULL,
  detected_at timestamptz NOT NULL DEFAULT now(),
  occurred_at timestamptz NULL,
  reported_by_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  responsible_user_id uuid NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  sample_id uuid NULL,
  experiment_id uuid NULL,
  eln_entry_id uuid NULL,
  equipment_id uuid NULL,
  inventory_lot_id uuid NULL,
  inventory_stock_movement_id uuid NULL,
  plant_material_id uuid NULL,
  culture_id uuid NULL,
  dataset_id uuid NULL,
  analysis_id uuid NULL,
  source_module varchar(48) NULL,
  source_record_type varchar(64) NULL,
  source_record_id uuid NULL,
  source_event_key varchar(160) NULL,
  event_source varchar(120) NULL,
  impact_area varchar(120) NULL,
  severity varchar(24) NOT NULL DEFAULT 'medium' CHECK (severity IN ('low', 'medium', 'high', 'critical')),
  priority varchar(24) NOT NULL DEFAULT 'medium' CHECK (priority IN ('low', 'medium', 'high', 'urgent')),
  status varchar(32) NOT NULL DEFAULT 'open' CHECK (
    status IN ('open', 'under_review', 'investigation', 'action_required', 'verification', 'closed', 'rejected')
  ),
  initial_assessment text NULL,
  attachments jsonb NOT NULL DEFAULT '[]'::jsonb,
  closed_at timestamptz NULL,
  closed_by_user_id uuid NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_quality_events_id_lab UNIQUE (id, lab_id),
  CONSTRAINT uq_quality_events_lab_code UNIQUE (lab_id, event_code),
  CONSTRAINT fk_qe_project_same_lab FOREIGN KEY (project_id, lab_id) REFERENCES public.projects(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_qe_sample_same_lab FOREIGN KEY (sample_id, lab_id) REFERENCES public.samples(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_qe_exp_same_lab FOREIGN KEY (experiment_id, lab_id) REFERENCES public.experiments(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_qe_eln_same_lab FOREIGN KEY (eln_entry_id, lab_id) REFERENCES public.eln_entries(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_qe_eq_same_lab FOREIGN KEY (equipment_id, lab_id) REFERENCES public.equipment(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_qe_inv_lot_same_lab FOREIGN KEY (inventory_lot_id, lab_id) REFERENCES public.inventory_lots(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_qe_inv_mov_same_lab FOREIGN KEY (inventory_stock_movement_id, lab_id) REFERENCES public.inventory_stock_movements(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_qe_pm_same_lab FOREIGN KEY (plant_material_id, lab_id) REFERENCES public.plant_materials(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_qe_culture_same_lab FOREIGN KEY (culture_id, lab_id) REFERENCES public.in_vitro_cultures(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_qe_dataset_same_lab FOREIGN KEY (dataset_id, lab_id) REFERENCES public.scientific_datasets(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_qe_analysis_same_lab FOREIGN KEY (analysis_id, lab_id) REFERENCES public.statistical_analyses(id, lab_id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX uq_quality_events_lab_source_key
  ON public.quality_events(lab_id, source_event_key)
  WHERE source_event_key IS NOT NULL;

CREATE INDEX idx_quality_events_lab_status
  ON public.quality_events(lab_id, status, severity, created_at DESC);

CREATE TABLE public.quality_event_status_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  quality_event_id uuid NOT NULL,
  from_status varchar(32) NULL,
  to_status varchar(32) NOT NULL,
  changed_by_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  notes text NULL,
  changed_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT fk_qesh_event_same_lab FOREIGN KEY (quality_event_id, lab_id)
    REFERENCES public.quality_events(id, lab_id) ON DELETE RESTRICT
);

CREATE INDEX idx_qesh_event_time
  ON public.quality_event_status_history(lab_id, quality_event_id, changed_at DESC);

-- ============================================================================
-- 2. Risk Assessments (Append-only / Immutable History)
-- ============================================================================

CREATE TABLE public.quality_risk_assessments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  quality_event_id uuid NOT NULL,
  likelihood integer NOT NULL CHECK (likelihood BETWEEN 1 AND 5),
  impact integer NOT NULL CHECK (impact BETWEEN 1 AND 5),
  detectability integer NOT NULL CHECK (detectability BETWEEN 1 AND 5),
  risk_score integer NOT NULL CHECK (risk_score >= 1),
  risk_level varchar(24) NOT NULL CHECK (risk_level IN ('low', 'medium', 'high', 'critical')),
  scoring_method varchar(64) NOT NULL DEFAULT 'fmea_5x5x5',
  thresholds_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb,
  rationale text NULL,
  mitigation_recommendation text NULL,
  reassessment_date date NULL,
  residual_risk_score integer NULL CHECK (residual_risk_score IS NULL OR residual_risk_score >= 1),
  residual_risk_level varchar(24) NULL CHECK (residual_risk_level IS NULL OR residual_risk_level IN ('low', 'medium', 'high', 'critical')),
  assessed_by_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  assessed_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT fk_qra_event_same_lab FOREIGN KEY (quality_event_id, lab_id)
    REFERENCES public.quality_events(id, lab_id) ON DELETE RESTRICT
);

CREATE INDEX idx_qra_event_time
  ON public.quality_risk_assessments(lab_id, quality_event_id, assessed_at DESC);

-- ============================================================================
-- 3. Root Cause Analyses (Immutable once completed)
-- ============================================================================

CREATE TABLE public.quality_root_cause_analyses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  quality_event_id uuid NOT NULL,
  method varchar(48) NOT NULL CHECK (
    method IN ('5_why', 'fishbone', 'root_cause_classification', 'free_form')
  ),
  investigation_question text NOT NULL,
  cause_effect_data jsonb NOT NULL DEFAULT '{}'::jsonb,
  root_cause text NULL,
  evidence_and_notes text NULL,
  conclusion text NULL,
  status varchar(24) NOT NULL DEFAULT 'in_progress' CHECK (status IN ('in_progress', 'completed')),
  completed_at timestamptz NULL,
  investigated_by_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  investigated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT fk_qrca_event_same_lab FOREIGN KEY (quality_event_id, lab_id)
    REFERENCES public.quality_events(id, lab_id) ON DELETE RESTRICT
);

CREATE INDEX idx_qrca_event_time
  ON public.quality_root_cause_analyses(lab_id, quality_event_id, investigated_at DESC);

-- ============================================================================
-- 4. CAPA (Corrective and Preventive Actions) & History
-- ============================================================================

CREATE TABLE public.quality_capa_actions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  capa_code varchar(64) NOT NULL CHECK (
    capa_code = pg_catalog.btrim(capa_code)
    AND pg_catalog.char_length(capa_code) BETWEEN 2 AND 64
  ),
  quality_event_id uuid NOT NULL,
  action_type varchar(32) NOT NULL CHECK (
    action_type IN ('corrective', 'preventive', 'containment', 'immediate_correction')
  ),
  description text NOT NULL,
  responsible_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  start_date date NOT NULL DEFAULT CURRENT_DATE,
  target_due_date date NOT NULL,
  completed_at timestamptz NULL,
  status varchar(24) NOT NULL DEFAULT 'planned' CHECK (
    status IN ('planned', 'in_progress', 'completed', 'verified', 'ineffective', 'cancelled')
  ),
  completion_evidence text NULL,
  effectiveness_evaluation text NULL,
  verified_by_user_id uuid NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  verified_at timestamptz NULL,
  replaces_capa_id uuid NULL,
  created_by_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_quality_capa_id_lab UNIQUE (id, lab_id),
  CONSTRAINT uq_quality_capa_lab_code UNIQUE (lab_id, capa_code),
  CONSTRAINT fk_capa_event_same_lab FOREIGN KEY (quality_event_id, lab_id)
    REFERENCES public.quality_events(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_capa_replaces_same_lab FOREIGN KEY (replaces_capa_id, lab_id)
    REFERENCES public.quality_capa_actions(id, lab_id) ON DELETE RESTRICT
);

CREATE INDEX idx_quality_capa_lab_status_due
  ON public.quality_capa_actions(lab_id, status, target_due_date);

CREATE TABLE public.quality_capa_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  capa_id uuid NOT NULL,
  from_status varchar(24) NULL,
  to_status varchar(24) NOT NULL,
  notes text NULL,
  changed_by_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  changed_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT fk_capa_hist_same_lab FOREIGN KEY (capa_id, lab_id)
    REFERENCES public.quality_capa_actions(id, lab_id) ON DELETE RESTRICT
);

CREATE INDEX idx_quality_capa_history_capa
  ON public.quality_capa_history(lab_id, capa_id, changed_at DESC);

-- ============================================================================
-- 5. Change Control & History
-- ============================================================================

CREATE TABLE public.quality_change_controls (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  change_code varchar(64) NOT NULL CHECK (
    change_code = pg_catalog.btrim(change_code)
    AND pg_catalog.char_length(change_code) BETWEEN 2 AND 64
  ),
  change_type varchar(32) NOT NULL CHECK (
    change_type IN (
      'sop_protocol',
      'equipment',
      'method',
      'material',
      'software_system',
      'process',
      'storage_condition',
      'other'
    )
  ),
  title varchar(240) NOT NULL,
  requested_by_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  requested_at timestamptz NOT NULL DEFAULT now(),
  justification text NOT NULL,
  current_state text NOT NULL,
  proposed_state text NOT NULL,
  impact_analysis text NULL,
  risk_assessment_summary text NULL,
  project_id uuid NULL,
  affected_modules jsonb NOT NULL DEFAULT '[]'::jsonb,
  implementation_plan text NULL,
  implementation_date date NULL,
  verification_result text NULL,
  status varchar(24) NOT NULL DEFAULT 'draft' CHECK (
    status IN ('draft', 'submitted', 'under_review', 'approved', 'rejected', 'implementing', 'verification', 'closed', 'cancelled')
  ),
  approved_by_user_id uuid NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  approved_at timestamptz NULL,
  verified_by_user_id uuid NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  verified_at timestamptz NULL,
  closed_at timestamptz NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_quality_cc_id_lab UNIQUE (id, lab_id),
  CONSTRAINT uq_quality_cc_lab_code UNIQUE (lab_id, change_code),
  CONSTRAINT fk_qcc_project_same_lab FOREIGN KEY (project_id, lab_id)
    REFERENCES public.projects(id, lab_id) ON DELETE RESTRICT
);

CREATE INDEX idx_quality_cc_lab_status
  ON public.quality_change_controls(lab_id, status, requested_at DESC);

CREATE TABLE public.quality_change_control_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  change_control_id uuid NOT NULL,
  from_status varchar(24) NULL,
  to_status varchar(24) NOT NULL,
  notes text NULL,
  changed_by_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  changed_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT fk_qcc_hist_same_lab FOREIGN KEY (change_control_id, lab_id)
    REFERENCES public.quality_change_controls(id, lab_id) ON DELETE RESTRICT
);

CREATE INDEX idx_quality_cc_history_cc
  ON public.quality_change_control_history(lab_id, change_control_id, changed_at DESC);

-- ============================================================================
-- 6. Internal Audits & Findings
-- ============================================================================

CREATE TABLE public.quality_internal_audits (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  audit_code varchar(64) NOT NULL CHECK (
    audit_code = pg_catalog.btrim(audit_code)
    AND pg_catalog.char_length(audit_code) BETWEEN 2 AND 64
  ),
  title varchar(240) NOT NULL,
  audit_type varchar(64) NOT NULL,
  scope text NOT NULL,
  lead_auditor_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  planned_date date NOT NULL,
  actual_date date NULL,
  checklist jsonb NOT NULL DEFAULT '[]'::jsonb,
  attachments jsonb NOT NULL DEFAULT '[]'::jsonb,
  audit_result varchar(64) NULL,
  report_summary text NULL,
  status varchar(24) NOT NULL DEFAULT 'planned' CHECK (
    status IN ('planned', 'in_progress', 'completed', 'archived')
  ),
  completed_at timestamptz NULL,
  completed_by_user_id uuid NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  created_by_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_quality_audits_id_lab UNIQUE (id, lab_id),
  CONSTRAINT uq_quality_audits_lab_code UNIQUE (lab_id, audit_code)
);

CREATE INDEX idx_quality_audits_lab_status
  ON public.quality_internal_audits(lab_id, status, planned_date DESC);

CREATE TABLE public.quality_audit_findings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  audit_id uuid NOT NULL,
  finding_code varchar(64) NOT NULL,
  title varchar(240) NOT NULL,
  severity varchar(24) NOT NULL DEFAULT 'minor' CHECK (severity IN ('observation', 'minor', 'major', 'critical')),
  description text NOT NULL,
  evidence text NULL,
  linked_quality_event_id uuid NULL,
  follow_up_action text NULL,
  is_addendum boolean NOT NULL DEFAULT false,
  created_by_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_audit_findings_audit_code UNIQUE (audit_id, finding_code),
  CONSTRAINT fk_qaf_audit_same_lab FOREIGN KEY (audit_id, lab_id)
    REFERENCES public.quality_internal_audits(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_qaf_qe_same_lab FOREIGN KEY (linked_quality_event_id, lab_id)
    REFERENCES public.quality_events(id, lab_id) ON DELETE RESTRICT
);

CREATE INDEX idx_quality_audit_findings_audit
  ON public.quality_audit_findings(lab_id, audit_id, created_at DESC);

-- ============================================================================
-- 7. Controlled Document Management (Integrated with Protocols)
-- ============================================================================

CREATE TABLE public.controlled_documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  document_code varchar(64) NOT NULL CHECK (
    document_code = pg_catalog.btrim(document_code)
    AND pg_catalog.char_length(document_code) BETWEEN 2 AND 64
  ),
  title varchar(240) NOT NULL,
  document_type varchar(32) NOT NULL CHECK (
    document_type IN ('sop', 'work_instruction', 'form', 'policy', 'guideline', 'template', 'other')
  ),
  current_version_number integer NOT NULL DEFAULT 1 CHECK (current_version_number >= 1),
  status varchar(24) NOT NULL DEFAULT 'draft' CHECK (
    status IN ('draft', 'under_review', 'approved', 'effective', 'obsolete', 'archived')
  ),
  linked_protocol_id uuid NULL,
  prepared_by_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_controlled_docs_id_lab UNIQUE (id, lab_id),
  CONSTRAINT uq_controlled_docs_lab_code UNIQUE (lab_id, document_code),
  CONSTRAINT fk_cdoc_protocol_same_lab FOREIGN KEY (linked_protocol_id, lab_id)
    REFERENCES public.protocols(id, lab_id) ON DELETE RESTRICT
);

CREATE INDEX idx_controlled_docs_lab_status
  ON public.controlled_documents(lab_id, status, document_type);

CREATE TABLE public.controlled_document_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  document_id uuid NOT NULL,
  version_number integer NOT NULL CHECK (version_number >= 1),
  title_snapshot varchar(240) NOT NULL,
  content_summary text NOT NULL,
  file_reference text NULL,
  change_description text NULL,
  status varchar(24) NOT NULL DEFAULT 'draft' CHECK (
    status IN ('draft', 'under_review', 'approved', 'effective', 'obsolete', 'archived')
  ),
  prepared_by_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  reviewed_by_user_id uuid NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  reviewed_at timestamptz NULL,
  approved_by_user_id uuid NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  approved_at timestamptz NULL,
  effective_date date NULL,
  review_due_date date NULL,
  linked_protocol_version_id uuid NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_cdoc_ver_doc_num UNIQUE (document_id, version_number),
  CONSTRAINT fk_cdoc_ver_doc_same_lab FOREIGN KEY (document_id, lab_id)
    REFERENCES public.controlled_documents(id, lab_id) ON DELETE RESTRICT
);

CREATE INDEX idx_cdoc_versions_doc
  ON public.controlled_document_versions(lab_id, document_id, version_number DESC);

-- ============================================================================
-- 8. In-App Quality Notifications & Report Exports
-- ============================================================================

CREATE TABLE public.quality_notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  recipient_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  notification_type varchar(48) NOT NULL,
  title varchar(240) NOT NULL,
  message text NOT NULL,
  entity_type varchar(48) NULL,
  entity_id uuid NULL,
  severity varchar(24) NOT NULL DEFAULT 'info' CHECK (severity IN ('info', 'warning', 'high', 'critical')),
  is_read boolean NOT NULL DEFAULT false,
  read_at timestamptz NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_quality_notifications_recipient
  ON public.quality_notifications(lab_id, recipient_user_id, is_read, created_at DESC);

CREATE TABLE public.quality_report_exports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  report_type varchar(64) NOT NULL,
  filters jsonb NOT NULL DEFAULT '{}'::jsonb,
  row_count integer NOT NULL DEFAULT 0,
  exported_by_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ============================================================================
-- 9. Triggers: Immutability & Workflow Guards
-- ============================================================================

CREATE OR REPLACE FUNCTION public.fn_prevent_y11_immutable_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_TABLE_NAME = 'quality_root_cause_analyses' THEN
    IF TG_OP = 'UPDATE' AND OLD.status = 'in_progress' THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'IMMUTABLE_QUALITY_RECORD: Completed root cause analysis cannot be modified or deleted'
      USING ERRCODE = '42501';
  END IF;

  IF TG_TABLE_NAME = 'quality_internal_audits' THEN
    IF TG_OP = 'UPDATE' AND OLD.status IN ('planned', 'in_progress') THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'IMMUTABLE_QUALITY_RECORD: Completed internal audit cannot be modified or deleted'
      USING ERRCODE = '42501';
  END IF;

  IF TG_TABLE_NAME = 'controlled_document_versions' THEN
    IF TG_OP = 'UPDATE' AND OLD.status IN ('draft', 'under_review') THEN
      RETURN NEW;
    END IF;
    IF TG_OP = 'UPDATE' AND OLD.status = 'approved' AND NEW.status IN ('effective', 'obsolete', 'archived')
       AND NEW.content_summary = OLD.content_summary
       AND COALESCE(NEW.file_reference, '') = COALESCE(OLD.file_reference, '') THEN
      RETURN NEW;
    END IF;
    IF TG_OP = 'UPDATE' AND OLD.status = 'effective' AND NEW.status IN ('obsolete', 'archived')
       AND NEW.content_summary = OLD.content_summary
       AND COALESCE(NEW.file_reference, '') = COALESCE(OLD.file_reference, '') THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'IMMUTABLE_CONTROLLED_DOCUMENT: Approved/effective document version content cannot be modified; create a new version'
      USING ERRCODE = '42501';
  END IF;

  RAISE EXCEPTION 'IMMUTABLE_QUALITY_RECORD: % records cannot be modified or deleted', TG_TABLE_NAME
    USING ERRCODE = '42501';
END;
$$;

ALTER FUNCTION public.fn_prevent_y11_immutable_mutation() OWNER TO lims_owner;

CREATE TRIGGER trg_qesh_immutable
  BEFORE UPDATE OR DELETE ON public.quality_event_status_history
  FOR EACH ROW EXECUTE FUNCTION public.fn_prevent_y11_immutable_mutation();

CREATE TRIGGER trg_qra_immutable
  BEFORE UPDATE OR DELETE ON public.quality_risk_assessments
  FOR EACH ROW EXECUTE FUNCTION public.fn_prevent_y11_immutable_mutation();

CREATE TRIGGER trg_qrca_immutable
  BEFORE UPDATE OR DELETE ON public.quality_root_cause_analyses
  FOR EACH ROW EXECUTE FUNCTION public.fn_prevent_y11_immutable_mutation();

CREATE TRIGGER trg_capa_history_immutable
  BEFORE UPDATE OR DELETE ON public.quality_capa_history
  FOR EACH ROW EXECUTE FUNCTION public.fn_prevent_y11_immutable_mutation();

CREATE TRIGGER trg_qcc_history_immutable
  BEFORE UPDATE OR DELETE ON public.quality_change_control_history
  FOR EACH ROW EXECUTE FUNCTION public.fn_prevent_y11_immutable_mutation();

CREATE TRIGGER trg_audits_immutable
  BEFORE UPDATE OR DELETE ON public.quality_internal_audits
  FOR EACH ROW EXECUTE FUNCTION public.fn_prevent_y11_immutable_mutation();

CREATE TRIGGER trg_cdoc_versions_immutable
  BEFORE UPDATE OR DELETE ON public.controlled_document_versions
  FOR EACH ROW EXECUTE FUNCTION public.fn_prevent_y11_immutable_mutation();

CREATE TRIGGER trg_qreport_exports_immutable
  BEFORE UPDATE OR DELETE ON public.quality_report_exports
  FOR EACH ROW EXECUTE FUNCTION public.fn_prevent_y11_immutable_mutation();

CREATE OR REPLACE FUNCTION public.fn_guard_change_control_approval()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF NEW.status IN ('implementing', 'verification', 'closed') THEN
    IF OLD.approved_at IS NULL OR OLD.approved_by_user_id IS NULL THEN
      RAISE EXCEPTION 'CHANGE_CONTROL_NOT_APPROVED: Unapproved change control cannot be implemented or closed'
        USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

ALTER FUNCTION public.fn_guard_change_control_approval() OWNER TO lims_owner;

CREATE TRIGGER trg_change_control_approval_guard
  BEFORE UPDATE ON public.quality_change_controls
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_guard_change_control_approval();

-- ============================================================================
-- 10. Row Level Security (ENABLE + FORCE) & Least-Privilege Grants
-- ============================================================================

DO $$
DECLARE
  t text;
  y11_tables text[] := ARRAY[
    'quality_events',
    'quality_event_status_history',
    'quality_risk_assessments',
    'quality_root_cause_analyses',
    'quality_capa_actions',
    'quality_capa_history',
    'quality_change_controls',
    'quality_change_control_history',
    'quality_internal_audits',
    'quality_audit_findings',
    'controlled_documents',
    'controlled_document_versions',
    'quality_notifications',
    'quality_report_exports'
  ];
BEGIN
  FOREACH t IN ARRAY y11_tables LOOP
    EXECUTE format('ALTER TABLE public.%I OWNER TO lims_owner', t);
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY owner_admin_policy ON public.%I FOR ALL TO lims_owner USING (true) WITH CHECK (true)',
      t
    );
    EXECUTE format(
      'CREATE POLICY lab_isolation_policy ON public.%I FOR ALL TO lims_app USING (lab_id = public.app_current_lab_id()) WITH CHECK (lab_id = public.app_current_lab_id())',
      t
    );
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC, lims_app', t);
  END LOOP;
END;
$$;

GRANT SELECT, INSERT, UPDATE ON TABLE
  public.quality_events,
  public.quality_root_cause_analyses,
  public.quality_capa_actions,
  public.quality_change_controls,
  public.quality_internal_audits,
  public.quality_audit_findings,
  public.controlled_documents,
  public.controlled_document_versions,
  public.quality_notifications
TO lims_app;

GRANT SELECT, INSERT ON TABLE
  public.quality_event_status_history,
  public.quality_risk_assessments,
  public.quality_capa_history,
  public.quality_change_control_history,
  public.quality_report_exports
TO lims_app;
