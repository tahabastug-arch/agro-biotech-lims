-- ============================================================================
-- Migration 014: Plant Genetic Material & Germplasm Management (Y10)
-- ============================================================================
-- Adds:
--   1. plant_materials (germplasm accessions, breeding lines, cultivars, etc.)
--   2. plant_material_samples (M:N link to samples)
--   3. plant_material_relationships (pedigree / lineage with DB cycle guard)
--   4. seed_lots & seed_lot_movements (atomic inventory & germination history)
--   5. plant_explants (source material/seed lot/sample/ELN/experiment links)
--   6. in_vitro_cultures & subculture_events (reproducible culture chain)
--   7. plant_regenerations (regenerant plant tracking + independent material link)
--   8. synthetic_seed_batches & synthetic_seed_tests (encapsulation & history)
--   9. material_storage_records & material_storage_movements (cryo hierarchy & alerts)
--  10. plant_ploidy_verifications (immutable ploidy & genetic verification history)
--  11. plant_material_experiments, plant_material_dataset_links, plant_material_equipment_links
--
-- Security:
--   - ENABLE + FORCE ROW LEVEL SECURITY on all Y10 tables
--   - owner_admin_policy + lab_isolation_policy using app_current_lab_id()
--   - Least-privilege grants for lims_app (NO DELETE, NO TRUNCATE)
--   - Recursive CTE DB trigger preventing pedigree cycles
--   - Immutability triggers on all movement, event, test, and verification tables
-- ============================================================================

-- ============================================================================
-- 1. Plant Materials (Germplasm & Genetic Material Registry)
-- ============================================================================

CREATE TABLE public.plant_materials (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  material_code varchar(64) NOT NULL CHECK (
    material_code = pg_catalog.btrim(material_code)
    AND pg_catalog.char_length(material_code) BETWEEN 2 AND 64
  ),
  name varchar(240) NOT NULL CHECK (
    pg_catalog.char_length(pg_catalog.btrim(name)) BETWEEN 2 AND 240
  ),
  material_type varchar(64) NOT NULL CHECK (
    material_type ~ '^[a-z0-9_]{2,64}$'
  ),
  scientific_name varchar(200) NULL,
  genus varchar(120) NULL,
  species varchar(120) NULL,
  subspecies varchar(120) NULL,
  cultivar_or_line varchar(160) NULL,
  genotype varchar(160) NULL,
  ploidy varchar(64) NULL,
  genetic_source text NULL,
  provider_institution_or_person varchar(240) NULL,
  acquisition_date date NULL,
  lab_entry_date date NULL,
  responsible_researcher_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  project_id uuid NULL,
  primary_sample_id uuid NULL,
  description text NULL,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (
    pg_catalog.jsonb_typeof(metadata) = 'object'
  ),
  status varchar(24) NOT NULL DEFAULT 'active' CHECK (
    status IN ('active', 'in_culture', 'regenerating', 'stored', 'depleted', 'archived')
  ),
  archived_at timestamptz NULL,
  created_by_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_plant_materials_id_lab UNIQUE (id, lab_id),
  CONSTRAINT uq_plant_materials_lab_code UNIQUE (lab_id, material_code),
  CONSTRAINT fk_plant_materials_project_same_lab FOREIGN KEY (project_id, lab_id)
    REFERENCES public.projects(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_plant_materials_primary_sample_same_lab FOREIGN KEY (primary_sample_id, lab_id)
    REFERENCES public.samples(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT chk_plant_materials_archived_ts CHECK (
    (status = 'archived' AND archived_at IS NOT NULL)
    OR (status <> 'archived' AND archived_at IS NULL)
  )
);

CREATE UNIQUE INDEX idx_plant_materials_lab_upper_code
  ON public.plant_materials(lab_id, pg_catalog.upper(material_code));

CREATE INDEX idx_plant_materials_lab_type_status
  ON public.plant_materials(lab_id, material_type, status, created_at DESC);

CREATE INDEX idx_plant_materials_lab_project
  ON public.plant_materials(lab_id, project_id)
  WHERE project_id IS NOT NULL;

CREATE INDEX idx_plant_materials_lab_genotype
  ON public.plant_materials(lab_id, genotype)
  WHERE genotype IS NOT NULL;

-- ============================================================================
-- 2. Plant Material <-> Sample Association (M:N)
-- ============================================================================

CREATE TABLE public.plant_material_samples (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  material_id uuid NOT NULL,
  sample_id uuid NOT NULL,
  relationship_note text NULL,
  linked_by_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  linked_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_plant_material_samples_pair UNIQUE (material_id, sample_id),
  CONSTRAINT fk_pm_samples_material_same_lab FOREIGN KEY (material_id, lab_id)
    REFERENCES public.plant_materials(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_pm_samples_sample_same_lab FOREIGN KEY (sample_id, lab_id)
    REFERENCES public.samples(id, lab_id) ON DELETE RESTRICT
);

CREATE INDEX idx_pm_samples_lab_material
  ON public.plant_material_samples(lab_id, material_id);

CREATE INDEX idx_pm_samples_lab_sample
  ON public.plant_material_samples(lab_id, sample_id);

-- ============================================================================
-- 3. Plant Material Relationships (Pedigree / Lineage with Cycle Guard)
-- ============================================================================

CREATE TABLE public.plant_material_relationships (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  source_material_id uuid NOT NULL,
  derived_material_id uuid NOT NULL,
  relationship_type varchar(48) NOT NULL CHECK (
    relationship_type IN (
      'maternal_parent',
      'paternal_parent',
      'cross_progeny',
      'selfing_progeny',
      'selection',
      'mutation_or_transformation',
      'tissue_culture_derived',
      'regeneration_derived',
      'subculture_or_propagation'
    )
  ),
  operation_date date NOT NULL DEFAULT CURRENT_DATE,
  performed_by_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  experiment_id uuid NULL,
  eln_entry_id uuid NULL,
  description text NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_pm_rel_not_self CHECK (source_material_id <> derived_material_id),
  CONSTRAINT uq_pm_rel_unique_edge UNIQUE (lab_id, source_material_id, derived_material_id, relationship_type),
  CONSTRAINT fk_pm_rel_source_same_lab FOREIGN KEY (source_material_id, lab_id)
    REFERENCES public.plant_materials(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_pm_rel_derived_same_lab FOREIGN KEY (derived_material_id, lab_id)
    REFERENCES public.plant_materials(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_pm_rel_experiment_same_lab FOREIGN KEY (experiment_id, lab_id)
    REFERENCES public.experiments(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_pm_rel_eln_same_lab FOREIGN KEY (eln_entry_id, lab_id)
    REFERENCES public.eln_entries(id, lab_id) ON DELETE RESTRICT
);

CREATE INDEX idx_pm_rel_source
  ON public.plant_material_relationships(lab_id, source_material_id);

CREATE INDEX idx_pm_rel_derived
  ON public.plant_material_relationships(lab_id, derived_material_id);

-- ============================================================================
-- 4. Seed Lots & Atomic Seed Lot Movements
-- ============================================================================

CREATE TABLE public.seed_lots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  material_id uuid NOT NULL,
  lot_code varchar(64) NOT NULL CHECK (
    lot_code = pg_catalog.btrim(lot_code)
    AND pg_catalog.char_length(lot_code) BETWEEN 2 AND 64
  ),
  harvest_date date NULL,
  production_year integer NULL CHECK (production_year IS NULL OR (production_year BETWEEN 1900 AND 2200)),
  quantity numeric(14, 4) NOT NULL DEFAULT 0 CHECK (quantity >= 0),
  unit varchar(32) NOT NULL DEFAULT 'seeds',
  storage_location_id uuid NULL,
  storage_location_text varchar(200) NULL,
  storage_temperature varchar(64) NULL,
  humidity_percent numeric(5, 2) NULL CHECK (humidity_percent IS NULL OR (humidity_percent >= 0 AND humidity_percent <= 100)),
  germination_rate numeric(5, 2) NULL CHECK (germination_rate IS NULL OR (germination_rate >= 0 AND germination_rate <= 100)),
  germination_test_date date NULL,
  viability_status varchar(32) NOT NULL DEFAULT 'untested' CHECK (
    viability_status IN ('viable', 'low_viability', 'non_viable', 'untested', 'archived')
  ),
  responsible_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  description text NULL,
  created_by_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_seed_lots_id_lab UNIQUE (id, lab_id),
  CONSTRAINT uq_seed_lots_lab_code UNIQUE (lab_id, lot_code),
  CONSTRAINT fk_seed_lots_material_same_lab FOREIGN KEY (material_id, lab_id)
    REFERENCES public.plant_materials(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_seed_lots_storage_loc_same_lab FOREIGN KEY (storage_location_id, lab_id)
    REFERENCES public.storage_locations(id, lab_id) ON DELETE RESTRICT
);

CREATE INDEX idx_seed_lots_lab_material
  ON public.seed_lots(lab_id, material_id, created_at DESC);

CREATE TABLE public.seed_lot_movements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  seed_lot_id uuid NOT NULL,
  movement_type varchar(32) NOT NULL CHECK (
    movement_type IN (
      'initial_stock',
      'addition',
      'usage',
      'sowing',
      'transfer',
      'disposal',
      'loss',
      'germination_test'
    )
  ),
  quantity_delta numeric(14, 4) NOT NULL,
  quantity_before numeric(14, 4) NOT NULL CHECK (quantity_before >= 0),
  quantity_after numeric(14, 4) NOT NULL CHECK (quantity_after >= 0),
  germination_rate_recorded numeric(5, 2) NULL CHECK (
    germination_rate_recorded IS NULL OR (germination_rate_recorded >= 0 AND germination_rate_recorded <= 100)
  ),
  germination_test_date date NULL,
  viability_status_recorded varchar(32) NULL CHECK (
    viability_status_recorded IS NULL OR viability_status_recorded IN ('viable', 'low_viability', 'non_viable', 'untested', 'archived')
  ),
  experiment_id uuid NULL,
  sample_id uuid NULL,
  performed_by_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  notes text NULL,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT fk_seed_lot_movements_lot_same_lab FOREIGN KEY (seed_lot_id, lab_id)
    REFERENCES public.seed_lots(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_seed_lot_movements_exp_same_lab FOREIGN KEY (experiment_id, lab_id)
    REFERENCES public.experiments(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_seed_lot_movements_sample_same_lab FOREIGN KEY (sample_id, lab_id)
    REFERENCES public.samples(id, lab_id) ON DELETE RESTRICT
);

CREATE INDEX idx_seed_lot_movements_lot_time
  ON public.seed_lot_movements(lab_id, seed_lot_id, occurred_at DESC);

-- ============================================================================
-- 5. Plant Explants
-- ============================================================================

CREATE TABLE public.plant_explants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  explant_code varchar(64) NOT NULL CHECK (
    explant_code = pg_catalog.btrim(explant_code)
    AND pg_catalog.char_length(explant_code) BETWEEN 2 AND 64
  ),
  material_id uuid NOT NULL,
  seed_lot_id uuid NULL,
  sample_id uuid NULL,
  explant_type varchar(64) NOT NULL CHECK (
    explant_type ~ '^[a-z0-9_]{2,64}$'
  ),
  collection_date date NOT NULL DEFAULT CURRENT_DATE,
  donor_plant_stage varchar(160) NULL,
  explant_age_or_stage varchar(160) NULL,
  sterilization_method varchar(200) NULL,
  sterilization_date date NULL,
  sterilization_materials text NULL,
  performed_by_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  experiment_id uuid NULL,
  eln_entry_id uuid NULL,
  description text NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_plant_explants_id_lab UNIQUE (id, lab_id),
  CONSTRAINT uq_plant_explants_lab_code UNIQUE (lab_id, explant_code),
  CONSTRAINT fk_plant_explants_material_same_lab FOREIGN KEY (material_id, lab_id)
    REFERENCES public.plant_materials(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_plant_explants_seed_lot_same_lab FOREIGN KEY (seed_lot_id, lab_id)
    REFERENCES public.seed_lots(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_plant_explants_sample_same_lab FOREIGN KEY (sample_id, lab_id)
    REFERENCES public.samples(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_plant_explants_exp_same_lab FOREIGN KEY (experiment_id, lab_id)
    REFERENCES public.experiments(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_plant_explants_eln_same_lab FOREIGN KEY (eln_entry_id, lab_id)
    REFERENCES public.eln_entries(id, lab_id) ON DELETE RESTRICT
);

CREATE INDEX idx_plant_explants_lab_material
  ON public.plant_explants(lab_id, material_id, collection_date DESC);

-- ============================================================================
-- 6. In Vitro Cultures & Subculture Events
-- ============================================================================

CREATE TABLE public.in_vitro_cultures (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  culture_code varchar(64) NOT NULL CHECK (
    culture_code = pg_catalog.btrim(culture_code)
    AND pg_catalog.char_length(culture_code) BETWEEN 2 AND 64
  ),
  explant_id uuid NULL,
  material_id uuid NOT NULL,
  parent_culture_id uuid NULL,
  experiment_id uuid NULL,
  eln_entry_id uuid NULL,
  media_name varchar(200) NOT NULL,
  media_code varchar(64) NULL,
  plant_growth_regulators text NULL,
  pgr_concentrations text NULL,
  initiation_date date NOT NULL DEFAULT CURRENT_DATE,
  culture_type varchar(48) NOT NULL CHECK (
    culture_type IN (
      'callus',
      'shoot',
      'root',
      'embryo',
      'somatic_embryogenesis',
      'organogenesis',
      'other'
    )
  ),
  culture_conditions text NULL,
  temperature_c numeric(5, 2) NULL,
  light_conditions varchar(120) NULL,
  photoperiod varchar(64) NULL,
  subculture_count integer NOT NULL DEFAULT 0 CHECK (subculture_count >= 0),
  status varchar(32) NOT NULL DEFAULT 'active' CHECK (
    status IN (
      'active',
      'developing',
      'contaminated',
      'necrotic',
      'ready_for_regeneration',
      'terminated',
      'archived'
    )
  ),
  contamination_status varchar(64) NOT NULL DEFAULT 'clean',
  observation_notes text NULL,
  inventory_item_id uuid NULL,
  inventory_stock_movement_id uuid NULL,
  equipment_id uuid NULL,
  equipment_usage_log_id uuid NULL,
  created_by_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_in_vitro_cultures_id_lab UNIQUE (id, lab_id),
  CONSTRAINT uq_in_vitro_cultures_lab_code UNIQUE (lab_id, culture_code),
  CONSTRAINT chk_in_vitro_cultures_not_self_parent CHECK (parent_culture_id IS NULL OR parent_culture_id <> id),
  CONSTRAINT fk_ivc_explant_same_lab FOREIGN KEY (explant_id, lab_id)
    REFERENCES public.plant_explants(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_ivc_material_same_lab FOREIGN KEY (material_id, lab_id)
    REFERENCES public.plant_materials(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_ivc_parent_culture_same_lab FOREIGN KEY (parent_culture_id, lab_id)
    REFERENCES public.in_vitro_cultures(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_ivc_exp_same_lab FOREIGN KEY (experiment_id, lab_id)
    REFERENCES public.experiments(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_ivc_eln_same_lab FOREIGN KEY (eln_entry_id, lab_id)
    REFERENCES public.eln_entries(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_ivc_inv_item_same_lab FOREIGN KEY (inventory_item_id, lab_id)
    REFERENCES public.inventory_items(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_ivc_inv_mov_same_lab FOREIGN KEY (inventory_stock_movement_id, lab_id)
    REFERENCES public.inventory_stock_movements(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_ivc_equipment_same_lab FOREIGN KEY (equipment_id, lab_id)
    REFERENCES public.equipment(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_ivc_eq_usage_same_lab FOREIGN KEY (equipment_usage_log_id, lab_id)
    REFERENCES public.equipment_usage_logs(id, lab_id) ON DELETE RESTRICT
);

CREATE INDEX idx_in_vitro_cultures_lab_material
  ON public.in_vitro_cultures(lab_id, material_id, initiation_date DESC);

CREATE INDEX idx_in_vitro_cultures_lab_status
  ON public.in_vitro_cultures(lab_id, status);

CREATE TABLE public.subculture_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  previous_culture_id uuid NOT NULL,
  new_culture_id uuid NOT NULL,
  subculture_date date NOT NULL DEFAULT CURRENT_DATE,
  transferred_amount varchar(120) NULL,
  new_media_name varchar(200) NOT NULL,
  new_media_code varchar(64) NULL,
  performed_by_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  eln_entry_id uuid NULL,
  inventory_stock_movement_id uuid NULL,
  notes text NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_subculture_distinct_cultures CHECK (previous_culture_id <> new_culture_id),
  CONSTRAINT fk_subculture_prev_same_lab FOREIGN KEY (previous_culture_id, lab_id)
    REFERENCES public.in_vitro_cultures(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_subculture_new_same_lab FOREIGN KEY (new_culture_id, lab_id)
    REFERENCES public.in_vitro_cultures(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_subculture_eln_same_lab FOREIGN KEY (eln_entry_id, lab_id)
    REFERENCES public.eln_entries(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_subculture_inv_mov_same_lab FOREIGN KEY (inventory_stock_movement_id, lab_id)
    REFERENCES public.inventory_stock_movements(id, lab_id) ON DELETE RESTRICT
);

CREATE INDEX idx_subculture_events_prev
  ON public.subculture_events(lab_id, previous_culture_id, subculture_date DESC);

CREATE INDEX idx_subculture_events_new
  ON public.subculture_events(lab_id, new_culture_id);

-- ============================================================================
-- 7. Plant Regenerations
-- ============================================================================

CREATE TABLE public.plant_regenerations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  regenerant_code varchar(64) NOT NULL CHECK (
    regenerant_code = pg_catalog.btrim(regenerant_code)
    AND pg_catalog.char_length(regenerant_code) BETWEEN 2 AND 64
  ),
  source_culture_id uuid NOT NULL,
  source_explant_id uuid NULL,
  material_id uuid NOT NULL,
  regenerant_material_id uuid NULL,
  regeneration_date date NOT NULL DEFAULT CURRENT_DATE,
  regeneration_method varchar(160) NULL,
  shoot_count integer NULL CHECK (shoot_count IS NULL OR shoot_count >= 0),
  rooting_status varchar(64) NULL,
  acclimatization_status varchar(64) NULL,
  survival_status varchar(64) NULL,
  ploidy varchar(64) NULL,
  experiment_id uuid NULL,
  eln_entry_id uuid NULL,
  description text NULL,
  created_by_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_plant_regenerations_id_lab UNIQUE (id, lab_id),
  CONSTRAINT uq_plant_regenerations_lab_code UNIQUE (lab_id, regenerant_code),
  CONSTRAINT fk_regen_culture_same_lab FOREIGN KEY (source_culture_id, lab_id)
    REFERENCES public.in_vitro_cultures(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_regen_explant_same_lab FOREIGN KEY (source_explant_id, lab_id)
    REFERENCES public.plant_explants(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_regen_material_same_lab FOREIGN KEY (material_id, lab_id)
    REFERENCES public.plant_materials(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_regen_new_material_same_lab FOREIGN KEY (regenerant_material_id, lab_id)
    REFERENCES public.plant_materials(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_regen_exp_same_lab FOREIGN KEY (experiment_id, lab_id)
    REFERENCES public.experiments(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_regen_eln_same_lab FOREIGN KEY (eln_entry_id, lab_id)
    REFERENCES public.eln_entries(id, lab_id) ON DELETE RESTRICT
);

CREATE INDEX idx_plant_regenerations_lab_material
  ON public.plant_regenerations(lab_id, material_id, regeneration_date DESC);

-- ============================================================================
-- 8. Synthetic Seed Batches & Conversion / Viability Tests
-- ============================================================================

CREATE TABLE public.synthetic_seed_batches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  batch_code varchar(64) NOT NULL CHECK (
    batch_code = pg_catalog.btrim(batch_code)
    AND pg_catalog.char_length(batch_code) BETWEEN 2 AND 64
  ),
  material_id uuid NOT NULL,
  source_explant_id uuid NULL,
  source_culture_id uuid NULL,
  encapsulation_date date NOT NULL DEFAULT CURRENT_DATE,
  encapsulation_method varchar(160) NULL,
  capsule_matrix varchar(160) NOT NULL,
  sodium_alginate_concentration varchar(64) NULL,
  calcium_chloride_concentration varchar(64) NULL,
  hardening_duration varchar(64) NULL,
  additives text NULL,
  storage_conditions text NULL,
  storage_temperature varchar(64) NULL,
  storage_duration varchar(64) NULL,
  batch_quantity integer NOT NULL CHECK (batch_quantity >= 0),
  capsule_integrity varchar(64) NULL,
  viability_status varchar(64) NULL,
  conversion_status varchar(64) NULL,
  experiment_id uuid NULL,
  eln_entry_id uuid NULL,
  inventory_stock_movement_id uuid NULL,
  equipment_usage_log_id uuid NULL,
  description text NULL,
  created_by_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_synthetic_seed_batches_id_lab UNIQUE (id, lab_id),
  CONSTRAINT uq_synthetic_seed_batches_lab_code UNIQUE (lab_id, batch_code),
  CONSTRAINT fk_syn_seed_material_same_lab FOREIGN KEY (material_id, lab_id)
    REFERENCES public.plant_materials(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_syn_seed_explant_same_lab FOREIGN KEY (source_explant_id, lab_id)
    REFERENCES public.plant_explants(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_syn_seed_culture_same_lab FOREIGN KEY (source_culture_id, lab_id)
    REFERENCES public.in_vitro_cultures(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_syn_seed_exp_same_lab FOREIGN KEY (experiment_id, lab_id)
    REFERENCES public.experiments(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_syn_seed_eln_same_lab FOREIGN KEY (eln_entry_id, lab_id)
    REFERENCES public.eln_entries(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_syn_seed_inv_mov_same_lab FOREIGN KEY (inventory_stock_movement_id, lab_id)
    REFERENCES public.inventory_stock_movements(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_syn_seed_eq_usage_same_lab FOREIGN KEY (equipment_usage_log_id, lab_id)
    REFERENCES public.equipment_usage_logs(id, lab_id) ON DELETE RESTRICT
);

CREATE INDEX idx_synthetic_seed_batches_lab_material
  ON public.synthetic_seed_batches(lab_id, material_id, encapsulation_date DESC);

CREATE TABLE public.synthetic_seed_tests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  batch_id uuid NOT NULL,
  test_date date NOT NULL DEFAULT CURRENT_DATE,
  sample_size integer NULL CHECK (sample_size IS NULL OR sample_size > 0),
  viability_percent numeric(5, 2) NULL CHECK (viability_percent IS NULL OR (viability_percent >= 0 AND viability_percent <= 100)),
  conversion_percent numeric(5, 2) NULL CHECK (conversion_percent IS NULL OR (conversion_percent >= 0 AND conversion_percent <= 100)),
  capsule_integrity varchar(64) NULL,
  converted_regeneration_id uuid NULL,
  experiment_id uuid NULL,
  eln_entry_id uuid NULL,
  notes text NULL,
  performed_by_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT fk_syn_seed_tests_batch_same_lab FOREIGN KEY (batch_id, lab_id)
    REFERENCES public.synthetic_seed_batches(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_syn_seed_tests_regen_same_lab FOREIGN KEY (converted_regeneration_id, lab_id)
    REFERENCES public.plant_regenerations(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_syn_seed_tests_exp_same_lab FOREIGN KEY (experiment_id, lab_id)
    REFERENCES public.experiments(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_syn_seed_tests_eln_same_lab FOREIGN KEY (eln_entry_id, lab_id)
    REFERENCES public.eln_entries(id, lab_id) ON DELETE RESTRICT
);

CREATE INDEX idx_synthetic_seed_tests_batch_date
  ON public.synthetic_seed_tests(lab_id, batch_id, test_date DESC);

-- ============================================================================
-- 9. Material Storage & Conservation Records + Transfer Movements
-- ============================================================================

CREATE TABLE public.material_storage_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  material_id uuid NOT NULL,
  storage_type varchar(48) NOT NULL CHECK (
    storage_type IN (
      'room_temperature',
      'cold_storage',
      'controlled_temperature',
      'deep_freezer',
      'cryogenic',
      'in_vitro_slow_growth',
      'other'
    )
  ),
  storage_location_id uuid NULL,
  storage_location_text varchar(240) NULL,
  cryo_tank varchar(80) NULL,
  cryo_rack varchar(80) NULL,
  cryo_box varchar(80) NULL,
  cryo_tube varchar(80) NULL,
  temperature_c numeric(6, 2) NULL,
  start_date date NOT NULL DEFAULT CURRENT_DATE,
  next_check_date date NULL,
  last_checked_at timestamptz NULL,
  responsible_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  container_or_tube_code varchar(80) NULL,
  quantity numeric(14, 4) NOT NULL DEFAULT 0 CHECK (quantity >= 0),
  unit varchar(32) NULL,
  status varchar(32) NOT NULL DEFAULT 'active' CHECK (
    status IN ('active', 'transferred', 'depleted', 'discarded', 'archived')
  ),
  description text NULL,
  created_by_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_material_storage_records_id_lab UNIQUE (id, lab_id),
  CONSTRAINT fk_mat_storage_material_same_lab FOREIGN KEY (material_id, lab_id)
    REFERENCES public.plant_materials(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_mat_storage_loc_same_lab FOREIGN KEY (storage_location_id, lab_id)
    REFERENCES public.storage_locations(id, lab_id) ON DELETE RESTRICT
);

CREATE INDEX idx_material_storage_lab_material
  ON public.material_storage_records(lab_id, material_id, status);

CREATE INDEX idx_material_storage_next_check
  ON public.material_storage_records(lab_id, next_check_date)
  WHERE status = 'active' AND next_check_date IS NOT NULL;

CREATE TABLE public.material_storage_movements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  storage_record_id uuid NOT NULL,
  movement_type varchar(32) NOT NULL CHECK (
    movement_type IN ('initial_placement', 'transfer', 'check', 'quantity_adjustment', 'status_change')
  ),
  from_location_text text NULL,
  to_location_text text NULL,
  quantity_delta numeric(14, 4) NOT NULL DEFAULT 0,
  performed_by_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  notes text NULL,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT fk_mat_storage_mov_rec_same_lab FOREIGN KEY (storage_record_id, lab_id)
    REFERENCES public.material_storage_records(id, lab_id) ON DELETE RESTRICT
);

CREATE INDEX idx_material_storage_movements_rec
  ON public.material_storage_movements(lab_id, storage_record_id, occurred_at DESC);

-- ============================================================================
-- 10. Ploidy & Genetic Verification History (Immutable)
-- ============================================================================

CREATE TABLE public.plant_ploidy_verifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  material_id uuid NOT NULL,
  test_type varchar(48) NOT NULL CHECK (
    test_type IN (
      'chromosome_count',
      'flow_cytometry',
      'molecular_marker',
      'pcr_verification',
      'phenotypic',
      'other'
    )
  ),
  test_date date NOT NULL DEFAULT CURRENT_DATE,
  method_used varchar(200) NULL,
  result_summary text NOT NULL,
  ploidy_result varchar(64) NULL,
  verification_status varchar(32) NOT NULL DEFAULT 'verified' CHECK (
    verification_status IN ('verified', 'inconclusive', 'failed', 'pending')
  ),
  dataset_id uuid NULL,
  experiment_id uuid NULL,
  eln_entry_id uuid NULL,
  document_name varchar(240) NULL,
  document_url_or_path text NULL,
  performed_by_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT fk_ploidy_verif_material_same_lab FOREIGN KEY (material_id, lab_id)
    REFERENCES public.plant_materials(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_ploidy_verif_dataset_same_lab FOREIGN KEY (dataset_id, lab_id)
    REFERENCES public.scientific_datasets(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_ploidy_verif_exp_same_lab FOREIGN KEY (experiment_id, lab_id)
    REFERENCES public.experiments(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_ploidy_verif_eln_same_lab FOREIGN KEY (eln_entry_id, lab_id)
    REFERENCES public.eln_entries(id, lab_id) ON DELETE RESTRICT
);

CREATE INDEX idx_plant_ploidy_verif_lab_material
  ON public.plant_ploidy_verifications(lab_id, material_id, test_date DESC);

-- ============================================================================
-- 11. Cross-Module Links (Experiments, Datasets, Equipment)
-- ============================================================================

CREATE TABLE public.plant_material_experiments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  material_id uuid NOT NULL,
  experiment_id uuid NOT NULL,
  seed_lot_id uuid NULL,
  explant_id uuid NULL,
  culture_id uuid NULL,
  role_in_experiment varchar(64) NOT NULL DEFAULT 'tested_material',
  notes text NULL,
  linked_by_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  linked_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT fk_pm_exp_material_same_lab FOREIGN KEY (material_id, lab_id)
    REFERENCES public.plant_materials(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_pm_exp_experiment_same_lab FOREIGN KEY (experiment_id, lab_id)
    REFERENCES public.experiments(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_pm_exp_seed_lot_same_lab FOREIGN KEY (seed_lot_id, lab_id)
    REFERENCES public.seed_lots(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_pm_exp_explant_same_lab FOREIGN KEY (explant_id, lab_id)
    REFERENCES public.plant_explants(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_pm_exp_culture_same_lab FOREIGN KEY (culture_id, lab_id)
    REFERENCES public.in_vitro_cultures(id, lab_id) ON DELETE RESTRICT
);

CREATE INDEX idx_pm_exp_lab_material
  ON public.plant_material_experiments(lab_id, material_id);

CREATE INDEX idx_pm_exp_lab_experiment
  ON public.plant_material_experiments(lab_id, experiment_id);

CREATE TABLE public.plant_material_dataset_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  material_id uuid NOT NULL,
  dataset_id uuid NOT NULL,
  culture_stage varchar(80) NULL,
  treatment_note text NULL,
  linked_by_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  linked_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_pm_dataset_link UNIQUE (material_id, dataset_id),
  CONSTRAINT fk_pm_ds_material_same_lab FOREIGN KEY (material_id, lab_id)
    REFERENCES public.plant_materials(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_pm_ds_dataset_same_lab FOREIGN KEY (dataset_id, lab_id)
    REFERENCES public.scientific_datasets(id, lab_id) ON DELETE RESTRICT
);

CREATE INDEX idx_pm_ds_lab_material
  ON public.plant_material_dataset_links(lab_id, material_id);

CREATE TABLE public.plant_material_equipment_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE RESTRICT,
  material_id uuid NOT NULL,
  equipment_id uuid NOT NULL,
  equipment_usage_log_id uuid NULL,
  process_stage varchar(80) NULL,
  notes text NULL,
  linked_by_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  linked_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT fk_pm_eq_material_same_lab FOREIGN KEY (material_id, lab_id)
    REFERENCES public.plant_materials(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_pm_eq_equipment_same_lab FOREIGN KEY (equipment_id, lab_id)
    REFERENCES public.equipment(id, lab_id) ON DELETE RESTRICT,
  CONSTRAINT fk_pm_eq_usage_same_lab FOREIGN KEY (equipment_usage_log_id, lab_id)
    REFERENCES public.equipment_usage_logs(id, lab_id) ON DELETE RESTRICT
);

CREATE INDEX idx_pm_eq_lab_material
  ON public.plant_material_equipment_links(lab_id, material_id);

-- ============================================================================
-- 12. Triggers: Pedigree Cycle Guard & History Immutability
-- ============================================================================

CREATE OR REPLACE FUNCTION public.fn_prevent_plant_pedigree_cycle()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_cycle_found boolean := false;
BEGIN
  IF NEW.source_material_id = NEW.derived_material_id THEN
    RAISE EXCEPTION 'MATERIAL_PEDIGREE_CYCLE: A plant material cannot be its own ancestor'
      USING ERRCODE = '42501';
  END IF;

  -- Walk all ancestors of source_material_id; if derived_material_id appears, adding source -> derived creates a cycle.
  WITH RECURSIVE ancestors AS (
    SELECT r.source_material_id AS ancestor_id
    FROM public.plant_material_relationships r
    WHERE r.lab_id = NEW.lab_id
      AND r.derived_material_id = NEW.source_material_id
    UNION
    SELECT r.source_material_id
    FROM public.plant_material_relationships r
    JOIN ancestors a ON a.ancestor_id = r.derived_material_id
    WHERE r.lab_id = NEW.lab_id
  )
  SELECT EXISTS (
    SELECT 1 FROM ancestors WHERE ancestor_id = NEW.derived_material_id
  ) INTO v_cycle_found;

  IF v_cycle_found THEN
    RAISE EXCEPTION 'MATERIAL_PEDIGREE_CYCLE: Circular pedigree relationship is not allowed'
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$;

ALTER FUNCTION public.fn_prevent_plant_pedigree_cycle() OWNER TO lims_owner;

CREATE TRIGGER trg_plant_material_relationships_no_cycle
  BEFORE INSERT OR UPDATE ON public.plant_material_relationships
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_prevent_plant_pedigree_cycle();

CREATE OR REPLACE FUNCTION public.fn_prevent_y10_immutable_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION 'IMMUTABLE_PLANT_HISTORY_RECORD: % records cannot be modified or deleted', TG_TABLE_NAME
    USING ERRCODE = '42501';
END;
$$;

ALTER FUNCTION public.fn_prevent_y10_immutable_mutation() OWNER TO lims_owner;

CREATE TRIGGER trg_pm_relationships_immutable
  BEFORE UPDATE OR DELETE ON public.plant_material_relationships
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_prevent_y10_immutable_mutation();

CREATE TRIGGER trg_seed_lot_movements_immutable
  BEFORE UPDATE OR DELETE ON public.seed_lot_movements
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_prevent_y10_immutable_mutation();

CREATE TRIGGER trg_subculture_events_immutable
  BEFORE UPDATE OR DELETE ON public.subculture_events
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_prevent_y10_immutable_mutation();

CREATE TRIGGER trg_synthetic_seed_tests_immutable
  BEFORE UPDATE OR DELETE ON public.synthetic_seed_tests
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_prevent_y10_immutable_mutation();

CREATE TRIGGER trg_material_storage_movements_immutable
  BEFORE UPDATE OR DELETE ON public.material_storage_movements
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_prevent_y10_immutable_mutation();

CREATE TRIGGER trg_plant_ploidy_verifications_immutable
  BEFORE UPDATE OR DELETE ON public.plant_ploidy_verifications
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_prevent_y10_immutable_mutation();

-- ============================================================================
-- 13. Row Level Security (ENABLE + FORCE) & Least-Privilege Grants
-- ============================================================================

DO $$
DECLARE
  t text;
  y10_tables text[] := ARRAY[
    'plant_materials',
    'plant_material_samples',
    'plant_material_relationships',
    'seed_lots',
    'seed_lot_movements',
    'plant_explants',
    'in_vitro_cultures',
    'subculture_events',
    'plant_regenerations',
    'synthetic_seed_batches',
    'synthetic_seed_tests',
    'material_storage_records',
    'material_storage_movements',
    'plant_ploidy_verifications',
    'plant_material_experiments',
    'plant_material_dataset_links',
    'plant_material_equipment_links'
  ];
BEGIN
  FOREACH t IN ARRAY y10_tables LOOP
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
  public.plant_materials,
  public.seed_lots,
  public.plant_explants,
  public.in_vitro_cultures,
  public.plant_regenerations,
  public.synthetic_seed_batches,
  public.material_storage_records
TO lims_app;

GRANT SELECT, INSERT ON TABLE
  public.plant_material_samples,
  public.plant_material_relationships,
  public.seed_lot_movements,
  public.subculture_events,
  public.synthetic_seed_tests,
  public.material_storage_movements,
  public.plant_ploidy_verifications,
  public.plant_material_experiments,
  public.plant_material_dataset_links,
  public.plant_material_equipment_links
TO lims_app;
