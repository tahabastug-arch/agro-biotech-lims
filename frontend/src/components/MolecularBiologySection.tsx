import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  createMolecularConstructApi,
  createMolecularConstructLinkApi,
  createMolecularPlasmidApi,
  createMolecularPrimerApi,
  deleteMolecularConstructApi,
  deleteMolecularConstructLinkApi,
  deleteMolecularPlasmidApi,
  deleteMolecularPrimerApi,
  downloadPlasmidFastaApi,
  fetchExperiments,
  fetchPlantMaterialsApi,
  fetchSamples,
  listMolecularConstructLinksApi,
  listMolecularConstructsApi,
  listMolecularPlasmidsApi,
  listMolecularPrimersApi,
  parseMolecularPlasmidSequenceApi,
  triggerBrowserDownload,
  updateMolecularConstructApi,
  updateMolecularPlasmidApi,
  updateMolecularPrimerApi,
} from '../api/client.js';
import type {
  ConstructType,
  ConstructVerificationStatus,
  ExperimentSummaryItem,
  LabRole,
  MolecularConstructItem,
  MolecularEntityLinkItem,
  MolecularLinkRole,
  MolecularLinkTargetType,
  MolecularPlasmidItem,
  MolecularPrimerItem,
  ParsedSequencePreview,
  PlantMaterialSummaryItem,
  PlasmidVectorType,
  PrimerOrientation,
  ProjectSummaryItem,
  SampleItem,
  SequenceFormat,
} from '../types/api.js';
import { useI18n } from '../i18n/index.js';
import type { trMolecular } from '../i18n/locales/tr/molecular.js';
import { AdminDeleteConfirmDrawer } from './ui/AdminDeleteConfirmDrawer.js';
import { Drawer } from './ui/Drawer.js';
import { UiDropzone } from './ui/UiDropzone.js';

export interface MolecularBiologySectionProps {
  labId: string;
  userRole: LabRole;
  moduleWritable: boolean;
  projects: ProjectSummaryItem[];
}

type MolecularKey = keyof typeof trMolecular;

const ORIENTATION_LABEL_KEYS: Record<PrimerOrientation, MolecularKey> = {
  forward: 'molecular.orientation.forward',
  reverse: 'molecular.orientation.reverse',
  probe: 'molecular.orientation.probe',
  sgrna: 'molecular.orientation.sgrna',
  oligo: 'molecular.orientation.oligo',
};

const VECTOR_TYPE_LABEL_KEYS: Record<PlasmidVectorType, MolecularKey> = {
  cloning: 'molecular.vectorType.cloning',
  expression: 'molecular.vectorType.expression',
  binary_agrobacterium: 'molecular.vectorType.binary_agrobacterium',
  crispr_cas: 'molecular.vectorType.crispr_cas',
  viral: 'molecular.vectorType.viral',
  other: 'molecular.vectorType.other',
};

const CONSTRUCT_TYPE_LABEL_KEYS: Record<ConstructType, MolecularKey> = {
  crispr_edit: 'molecular.constructType.crispr_edit',
  overexpression: 'molecular.constructType.overexpression',
  rnai: 'molecular.constructType.rnai',
  reporter: 'molecular.constructType.reporter',
  pcr_amplicon: 'molecular.constructType.pcr_amplicon',
  marker_panel: 'molecular.constructType.marker_panel',
  other: 'molecular.constructType.other',
};

const VERIFICATION_STATUS_LABEL_KEYS: Record<ConstructVerificationStatus, MolecularKey> = {
  designed: 'molecular.verificationStatus.designed',
  cloned: 'molecular.verificationStatus.cloned',
  sequenced: 'molecular.verificationStatus.sequenced',
  validated: 'molecular.verificationStatus.validated',
  retired: 'molecular.verificationStatus.retired',
};

const VERIFICATION_STATUS_BADGE: Record<ConstructVerificationStatus, string> = {
  designed: 'badge-neutral',
  cloned: 'badge-info',
  sequenced: 'badge-warning',
  validated: 'badge-success',
  retired: 'badge-neutral',
};

const LINK_TARGET_LABEL_KEYS: Record<MolecularLinkTargetType, MolecularKey> = {
  plant_material: 'molecular.linkTarget.plant_material',
  sample: 'molecular.linkTarget.sample',
  experiment: 'molecular.linkTarget.experiment',
};

const LINK_ROLE_LABEL_KEYS: Record<MolecularLinkRole, MolecularKey> = {
  transformation: 'molecular.linkRole.transformation',
  genotyping: 'molecular.linkRole.genotyping',
  qpcr_assay: 'molecular.linkRole.qpcr_assay',
  validation: 'molecular.linkRole.validation',
};

const IUPAC_GC_WEIGHT: Record<string, number> = {
  A: 0,
  T: 0,
  U: 0,
  W: 0,
  G: 1,
  C: 1,
  S: 1,
  R: 0.5,
  Y: 0.5,
  K: 0.5,
  M: 0.5,
  N: 0.5,
  B: 2 / 3,
  V: 2 / 3,
  D: 1 / 3,
  H: 1 / 3,
};

export interface LivePrimerPreview {
  valid: boolean;
  cleaned: string;
  lengthBp: number;
  gcPercent: number;
  tmCelsius: number;
  invalidChars: string[];
}

export function computeLivePrimerPreview(rawSequence: string): LivePrimerPreview | null {
  const cleaned = rawSequence.replace(/[\s\d-]+/g, '').toUpperCase();
  if (!cleaned) return null;

  const invalidChars = Array.from(
    new Set(cleaned.split('').filter((ch) => !(ch in IUPAC_GC_WEIGHT)))
  );
  if (invalidChars.length > 0) {
    return {
      valid: false,
      cleaned,
      lengthBp: cleaned.length,
      gcPercent: 0,
      tmCelsius: 0,
      invalidChars,
    };
  }

  let gcSum = 0;
  for (const ch of cleaned) {
    gcSum += IUPAC_GC_WEIGHT[ch] ?? 0;
  }
  const lengthBp = cleaned.length;
  const gcPercent = Math.round((gcSum / lengthBp) * 10000) / 100;
  const tmRaw =
    lengthBp < 14
      ? 2 * (lengthBp - gcSum) + 4 * gcSum
      : 81.5 + 16.6 * Math.log10(0.05) + 0.41 * gcPercent - 600 / lengthBp;
  const tmCelsius = Math.round(tmRaw * 100) / 100;

  return {
    valid: true,
    cleaned,
    lengthBp,
    gcPercent,
    tmCelsius,
    invalidChars: [],
  };
}

export const MolecularBiologySection: React.FC<MolecularBiologySectionProps> = ({
  labId,
  userRole,
  moduleWritable,
  projects,
}) => {
  const { t, formatNumber } = useI18n();
  const canWrite = moduleWritable && userRole !== 'viewer';
  const isLabAdmin = userRole === 'lab_admin';
  const [molEditTarget, setMolEditTarget] = useState<
    | { kind: 'primer'; id: string; code: string; name: string; targetGene: string; notes: string }
    | { kind: 'plasmid'; id: string; code: string; name: string; backbone: string; notes: string }
    | { kind: 'construct'; id: string; code: string; name: string; targetLocus: string; notes: string }
    | null
  >(null);
  const [molEditSaving, setMolEditSaving] = useState(false);
  const [molDeleteTarget, setMolDeleteTarget] = useState<
    | { kind: 'primer' | 'plasmid' | 'construct'; id: string; label: string }
    | null
  >(null);
  const [activeTab, setActiveTab] = useState<'primers' | 'plasmids' | 'constructs'>('primers');

  const [primers, setPrimers] = useState<MolecularPrimerItem[]>([]);
  const [plasmids, setPlasmids] = useState<MolecularPlasmidItem[]>([]);
  const [constructs, setConstructs] = useState<MolecularConstructItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Filters
  const [primerSearch, setPrimerSearch] = useState('');
  const [primerOrientationFilter, setPrimerOrientationFilter] = useState<PrimerOrientation | ''>('');
  const [plasmidSearch, setPlasmidSearch] = useState('');
  const [vectorTypeFilter, setVectorTypeFilter] = useState<PlasmidVectorType | ''>('');
  const [constructSearch, setConstructSearch] = useState('');
  const [constructStatusFilter, setConstructStatusFilter] = useState<
    ConstructVerificationStatus | ''
  >('');

  // Primer Drawer
  const [primerDrawerOpen, setPrimerDrawerOpen] = useState(false);
  const [primerForm, setPrimerForm] = useState({
    code: '',
    name: '',
    sequence5To3: '',
    orientation: 'forward' as PrimerOrientation,
    targetGene: '',
    modification5: '',
    modification3: '',
    concentrationUm: '100',
    projectId: '',
    notes: '',
  });
  const [savingPrimer, setSavingPrimer] = useState(false);

  // Plasmid Drawer + FASTA/GenBank Parser
  const [plasmidDrawerOpen, setPlasmidDrawerOpen] = useState(false);
  const [plasmidForm, setPlasmidForm] = useState({
    code: '',
    name: '',
    backbone: '',
    vectorType: 'binary_agrobacterium' as PlasmidVectorType,
    sizeBp: '',
    resistanceMarkersInput: '',
    promoter: '',
    insertName: '',
    hostStrain: '',
    sequenceText: '',
    sequenceFormat: 'fasta' as SequenceFormat,
    sequenceFileId: '',
    isCircular: true,
    projectId: '',
    notes: '',
  });
  const [rawSequenceInput, setRawSequenceInput] = useState('');
  const [parsedPreview, setParsedPreview] = useState<ParsedSequencePreview | null>(null);
  const [parsingSequence, setParsingSequence] = useState(false);
  const [selectedSequenceFileName, setSelectedSequenceFileName] = useState<string | null>(null);
  const [savingPlasmid, setSavingPlasmid] = useState(false);

  // Construct Drawer + Entity Links
  const [constructDrawerOpen, setConstructDrawerOpen] = useState(false);
  const [constructForm, setConstructForm] = useState({
    code: '',
    name: '',
    constructType: 'crispr_edit' as ConstructType,
    plasmidId: '',
    forwardPrimerId: '',
    reversePrimerId: '',
    targetSpecies: '',
    targetLocus: '',
    expectedAmpliconBp: '',
    verificationStatus: 'designed' as ConstructVerificationStatus,
    projectId: '',
    notes: '',
  });
  const [savingConstruct, setSavingConstruct] = useState(false);

  const [selectedConstruct, setSelectedConstruct] = useState<MolecularConstructItem | null>(null);
  const [constructLinks, setConstructLinks] = useState<MolecularEntityLinkItem[]>([]);
  const [loadingLinks, setLoadingLinks] = useState(false);
  const [linkForm, setLinkForm] = useState({
    targetType: 'plant_material' as MolecularLinkTargetType,
    targetId: '',
    linkRole: 'transformation' as MolecularLinkRole,
    notes: '',
  });
  const [savingLink, setSavingLink] = useState(false);

  // Lookup lists for entity linking
  const [plantMaterials, setPlantMaterials] = useState<PlantMaterialSummaryItem[]>([]);
  const [samples, setSamples] = useState<SampleItem[]>([]);
  const [experiments, setExperiments] = useState<ExperimentSummaryItem[]>([]);

  const livePrimerPreview = useMemo(
    () => computeLivePrimerPreview(primerForm.sequence5To3),
    [primerForm.sequence5To3]
  );

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [prRes, plRes, coRes] = await Promise.all([
        listMolecularPrimersApi(),
        listMolecularPlasmidsApi(),
        listMolecularConstructsApi(),
      ]);
      setPrimers(prRes.items);
      setPlasmids(plRes.items);
      setConstructs(coRes.items);
      setSelectedConstruct((prev) =>
        prev ? coRes.items.find((c) => c.id === prev.id) ?? null : null
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : t('molecular.error.loadFailed'));
    } finally {
      setLoading(false);
    }
  }, [labId, t]);

  const loadLinkTargets = useCallback(async () => {
    try {
      const [pmRes, smpRes, expRes] = await Promise.all([
        fetchPlantMaterialsApi({ pageSize: 100 }).catch(() => ({ items: [] })),
        fetchSamples({ pageSize: 100 }).catch(() => ({ items: [] })),
        fetchExperiments({ pageSize: 100 }).catch(() => ({ items: [] })),
      ]);
      setPlantMaterials(pmRes.items);
      setSamples(smpRes.items);
      setExperiments(expRes.items);
    } catch {
      // Optional enrichment
    }
  }, [labId]);

  useEffect(() => {
    void loadAll();
    void loadLinkTargets();
  }, [loadAll, loadLinkTargets]);

  const loadConstructLinks = useCallback(async (constructId: string) => {
    setLoadingLinks(true);
    try {
      const res = await listMolecularConstructLinksApi(constructId);
      setConstructLinks(res.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('molecular.error.linksLoadFailed'));
    } finally {
      setLoadingLinks(false);
    }
  }, [t]);

  useEffect(() => {
    if (selectedConstruct) {
      void loadConstructLinks(selectedConstruct.id);
    } else {
      setConstructLinks([]);
    }
  }, [selectedConstruct?.id, loadConstructLinks]);

  const filteredPrimers = useMemo(() => {
    const q = primerSearch.trim().toLowerCase();
    return primers.filter((p) => {
      if (primerOrientationFilter && p.orientation !== primerOrientationFilter) return false;
      if (!q) return true;
      return (
        p.code.toLowerCase().includes(q) ||
        p.name.toLowerCase().includes(q) ||
        p.sequence5To3.toLowerCase().includes(q) ||
        (p.targetGene ?? '').toLowerCase().includes(q)
      );
    });
  }, [primers, primerSearch, primerOrientationFilter]);

  const filteredPlasmids = useMemo(() => {
    const q = plasmidSearch.trim().toLowerCase();
    return plasmids.filter((pl) => {
      if (vectorTypeFilter && pl.vectorType !== vectorTypeFilter) return false;
      if (!q) return true;
      return (
        pl.code.toLowerCase().includes(q) ||
        pl.name.toLowerCase().includes(q) ||
        (pl.backbone ?? '').toLowerCase().includes(q) ||
        (pl.insertName ?? '').toLowerCase().includes(q)
      );
    });
  }, [plasmids, plasmidSearch, vectorTypeFilter]);

  const filteredConstructs = useMemo(() => {
    const q = constructSearch.trim().toLowerCase();
    return constructs.filter((c) => {
      if (constructStatusFilter && c.verificationStatus !== constructStatusFilter) return false;
      if (!q) return true;
      return (
        c.code.toLowerCase().includes(q) ||
        c.name.toLowerCase().includes(q) ||
        (c.targetSpecies ?? '').toLowerCase().includes(q) ||
        (c.targetLocus ?? '').toLowerCase().includes(q)
      );
    });
  }, [constructs, constructSearch, constructStatusFilter]);

  const handleCreatePrimer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!livePrimerPreview?.valid) {
      setError(t('molecular.error.invalidIupac'));
      return;
    }
    setSavingPrimer(true);
    setError(null);
    setNotice(null);
    try {
      const res = await createMolecularPrimerApi({
        code: primerForm.code.trim(),
        name: primerForm.name.trim(),
        sequence5To3: primerForm.sequence5To3.trim(),
        orientation: primerForm.orientation,
        targetGene: primerForm.targetGene.trim() || null,
        modification5: primerForm.modification5.trim() || null,
        modification3: primerForm.modification3.trim() || null,
        concentrationUm: primerForm.concentrationUm.trim()
          ? Number(primerForm.concentrationUm)
          : null,
        projectId: primerForm.projectId || null,
        notes: primerForm.notes.trim() || null,
      });
      setPrimerDrawerOpen(false);
      setPrimerForm({
        code: '',
        name: '',
        sequence5To3: '',
        orientation: 'forward',
        targetGene: '',
        modification5: '',
        modification3: '',
        concentrationUm: '100',
        projectId: '',
        notes: '',
      });
      setNotice(
        t('molecular.notice.primerSaved', {
          code: res.primer.code,
          lengthBp: res.primer.lengthBp,
          gcPercent: res.primer.gcPercent,
          tmCelsius: res.primer.tmCelsius ?? '',
        })
      );
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('molecular.error.primerSaveFailed'));
    } finally {
      setSavingPrimer(false);
    }
  };

  const handleParseSequenceText = async (content: string, filename?: string) => {
    if (!content.trim()) return;
    setParsingSequence(true);
    setError(null);
    try {
      const { parsed } = await parseMolecularPlasmidSequenceApi({
        content,
        filename: filename ?? null,
      });
      setParsedPreview(parsed);
      setPlasmidForm((prev) => ({
        ...prev,
        code: prev.code || parsed.suggestedCode || '',
        name: prev.name || parsed.suggestedName || '',
        sizeBp: String(parsed.sizeBp),
        sequenceText: parsed.sequence,
        sequenceFormat: parsed.format,
        isCircular: parsed.isCircular,
        resistanceMarkersInput:
          prev.resistanceMarkersInput || parsed.detectedMarkers.join(', '),
      }));
      setNotice(
        t('molecular.notice.sequenceParsed', {
          format: parsed.format.toUpperCase(),
          sizeBp: parsed.sizeBp,
          gcPercent: parsed.gcPercent,
        })
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : t('molecular.error.sequenceParseFailed'));
    } finally {
      setParsingSequence(false);
    }
  };

  const handleSequenceFileDrop = async (file: File) => {
    setSelectedSequenceFileName(file.name);
    const content = await file.text();
    setRawSequenceInput(content);
    await handleParseSequenceText(content, file.name);
  };

  const handleCreatePlasmid = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingPlasmid(true);
    setError(null);
    setNotice(null);
    try {
      const markers = plasmidForm.resistanceMarkersInput
        .split(',')
        .map((m) => m.trim())
        .filter((m) => m.length > 0);
      const res = await createMolecularPlasmidApi({
        code: plasmidForm.code.trim(),
        name: plasmidForm.name.trim(),
        backbone: plasmidForm.backbone.trim() || null,
        vectorType: plasmidForm.vectorType,
        sizeBp: plasmidForm.sizeBp.trim() ? Number(plasmidForm.sizeBp) : null,
        resistanceMarkers: markers,
        promoter: plasmidForm.promoter.trim() || null,
        insertName: plasmidForm.insertName.trim() || null,
        hostStrain: plasmidForm.hostStrain.trim() || null,
        sequenceText: plasmidForm.sequenceText.trim() || null,
        sequenceFormat: plasmidForm.sequenceText.trim() ? plasmidForm.sequenceFormat : null,
        sequenceFileId: plasmidForm.sequenceFileId || null,
        isCircular: plasmidForm.isCircular,
        projectId: plasmidForm.projectId || null,
        notes: plasmidForm.notes.trim() || null,
      });
      setPlasmidDrawerOpen(false);
      setRawSequenceInput('');
      setParsedPreview(null);
      setPlasmidForm({
        code: '',
        name: '',
        backbone: '',
        vectorType: 'binary_agrobacterium',
        sizeBp: '',
        resistanceMarkersInput: '',
        promoter: '',
        insertName: '',
        hostStrain: '',
        sequenceText: '',
        sequenceFormat: 'fasta',
        sequenceFileId: '',
        isCircular: true,
        projectId: '',
        notes: '',
      });
      setNotice(t('molecular.notice.plasmidSaved', { code: res.plasmid.code }));
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('molecular.error.plasmidSaveFailed'));
    } finally {
      setSavingPlasmid(false);
    }
  };

  const handleDownloadPlasmidFasta = async (plasmid: MolecularPlasmidItem) => {
    setError(null);
    try {
      const { blob, fileName } = await downloadPlasmidFastaApi(plasmid.id, plasmid.code);
      triggerBrowserDownload(blob, fileName);
      setNotice(t('molecular.notice.fastaDownloaded', { fileName }));
    } catch (err) {
      setError(err instanceof Error ? err.message : t('molecular.error.fastaExportFailed'));
    }
  };

  const handleCreateConstruct = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingConstruct(true);
    setError(null);
    setNotice(null);
    try {
      const res = await createMolecularConstructApi({
        code: constructForm.code.trim(),
        name: constructForm.name.trim(),
        constructType: constructForm.constructType,
        plasmidId: constructForm.plasmidId || null,
        forwardPrimerId: constructForm.forwardPrimerId || null,
        reversePrimerId: constructForm.reversePrimerId || null,
        targetSpecies: constructForm.targetSpecies.trim() || null,
        targetLocus: constructForm.targetLocus.trim() || null,
        expectedAmpliconBp: constructForm.expectedAmpliconBp.trim()
          ? Number(constructForm.expectedAmpliconBp)
          : null,
        verificationStatus: constructForm.verificationStatus,
        projectId: constructForm.projectId || null,
        notes: constructForm.notes.trim() || null,
      });
      setConstructDrawerOpen(false);
      setConstructForm({
        code: '',
        name: '',
        constructType: 'crispr_edit',
        plasmidId: '',
        forwardPrimerId: '',
        reversePrimerId: '',
        targetSpecies: '',
        targetLocus: '',
        expectedAmpliconBp: '',
        verificationStatus: 'designed',
        projectId: '',
        notes: '',
      });
      setNotice(t('molecular.notice.constructCreated', { code: res.construct.code }));
      await loadAll();
      setSelectedConstruct(res.construct);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('molecular.error.constructSaveFailed'));
    } finally {
      setSavingConstruct(false);
    }
  };

  const handleConstructStatusUpdate = async (
    construct: MolecularConstructItem,
    nextStatus: ConstructVerificationStatus
  ) => {
    setError(null);
    try {
      await updateMolecularConstructApi(construct.id, { verificationStatus: nextStatus });
      setNotice(
        t('molecular.notice.verificationStatusUpdated', {
          code: construct.code,
          status: t(VERIFICATION_STATUS_LABEL_KEYS[nextStatus]),
        })
      );
      await loadAll();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : t('molecular.error.verificationStatusFailed')
      );
    }
  };

  const handleAddConstructLink = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedConstruct || !linkForm.targetId) return;
    setSavingLink(true);
    setError(null);
    try {
      await createMolecularConstructLinkApi(selectedConstruct.id, {
        targetType: linkForm.targetType,
        targetId: linkForm.targetId,
        linkRole: linkForm.linkRole,
        notes: linkForm.notes.trim() || null,
      });
      setLinkForm((prev) => ({ ...prev, targetId: '', notes: '' }));
      setNotice(t('molecular.notice.linkAdded'));
      await loadConstructLinks(selectedConstruct.id);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('molecular.error.linkAddFailed'));
    } finally {
      setSavingLink(false);
    }
  };

  const handleDeleteConstructLink = async (linkId: string) => {
    if (!selectedConstruct) return;
    setError(null);
    try {
      await deleteMolecularConstructLinkApi(selectedConstruct.id, linkId);
      setNotice(t('molecular.notice.linkRemoved'));
      await loadConstructLinks(selectedConstruct.id);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('molecular.error.linkRemoveFailed'));
    }
  };

  const targetOptions = useMemo(() => {
    if (linkForm.targetType === 'plant_material') {
      return plantMaterials.map((pm) => ({
        id: pm.id,
        label: `${pm.materialCode} — ${pm.name || pm.genotype || pm.species || pm.materialCode}`,
      }));
    }
    if (linkForm.targetType === 'sample') {
      return samples.map((s) => ({
        id: s.id,
        label: `${s.sampleCode} — ${s.name}`,
      }));
    }
    return experiments.map((ex) => ({
      id: ex.id,
      label: `${ex.experimentCode} — ${ex.title}`,
    }));
  }, [linkForm.targetType, plantMaterials, samples, experiments]);

  return (
    <div className="section-stack" data-testid="molecular-biology-section">
      <div className="section-topbar">
        <div>
          <h2 className="section-title">{t('molecular.sectionTitle')}</h2>
          <p className="section-desc">{t('molecular.sectionDesc')}</p>
        </div>
        <div className="ui-action-row">
          {canWrite && activeTab === 'primers' && (
            <button
              type="button"
              className="btn-primary"
              data-testid="new-primer-btn"
              onClick={() => setPrimerDrawerOpen(true)}
            >
              {t('molecular.newPrimerBtn')}
            </button>
          )}
          {canWrite && activeTab === 'plasmids' && (
            <button
              type="button"
              className="btn-primary"
              data-testid="new-plasmid-btn"
              onClick={() => setPlasmidDrawerOpen(true)}
            >
              {t('molecular.newPlasmidBtn')}
            </button>
          )}
          {canWrite && activeTab === 'constructs' && (
            <button
              type="button"
              className="btn-primary"
              data-testid="new-construct-btn"
              onClick={() => setConstructDrawerOpen(true)}
            >
              {t('molecular.newConstructBtn')}
            </button>
          )}
        </div>
      </div>

      <div className="ui-tab-strip" role="tablist" aria-label={t('molecular.tabsAriaLabel')}>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'primers'}
          data-testid="mol-tab-primers"
          className={`ui-tab-pill ${activeTab === 'primers' ? 'active' : ''}`}
          onClick={() => setActiveTab('primers')}
        >
          {t('molecular.tab.primers', { count: primers.length })}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'plasmids'}
          data-testid="mol-tab-plasmids"
          className={`ui-tab-pill ${activeTab === 'plasmids' ? 'active' : ''}`}
          onClick={() => setActiveTab('plasmids')}
        >
          {t('molecular.tab.plasmids', { count: plasmids.length })}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'constructs'}
          data-testid="mol-tab-constructs"
          className={`ui-tab-pill ${activeTab === 'constructs' ? 'active' : ''}`}
          onClick={() => setActiveTab('constructs')}
        >
          {t('molecular.tab.constructs', { count: constructs.length })}
        </button>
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

      {/* TAB 1: PRIMERS */}
      {activeTab === 'primers' && (
        <div className="section-stack" data-testid="mol-primers-panel">
          <div className="filter-grid">
            <input
              type="text"
              className="ui-input filter-grid-search"
              placeholder={t('molecular.primers.searchPlaceholder')}
              value={primerSearch}
              onChange={(e) => setPrimerSearch(e.target.value)}
            />
            <select
              className="ui-select"
              value={primerOrientationFilter}
              onChange={(e) =>
                setPrimerOrientationFilter(e.target.value as PrimerOrientation | '')
              }
            >
              <option value="">{t('molecular.primers.allOrientations')}</option>
              {(Object.entries(ORIENTATION_LABEL_KEYS) as Array<[PrimerOrientation, MolecularKey]>).map(
                ([k, labelKey]) => (
                  <option key={k} value={k}>
                    {t(labelKey)}
                  </option>
                )
              )}
            </select>
          </div>

          <div className="table-responsive">
            <table className="data-table">
              <thead>
                <tr>
                  <th>{t('molecular.primers.colCode')}</th>
                  <th>{t('molecular.primers.colNameTarget')}</th>
                  <th>{t('molecular.primers.colOrientation')}</th>
                  <th>{t('molecular.primers.colSequence')}</th>
                  <th>{t('molecular.primers.colLength')}</th>
                  <th>{t('molecular.primers.colGc')}</th>
                  <th>{t('molecular.primers.colTm')}</th>
                  <th>{t('molecular.primers.colConcentration')}</th>
                  {isLabAdmin && <th className="col-actions">{t('molecular.plasmids.colAction')}</th>}
                </tr>
              </thead>
              <tbody>
                {loading ? (
                  <tr>
                    <td colSpan={isLabAdmin ? 9 : 8} className="empty-state">
                      {t('molecular.primers.loading')}
                    </td>
                  </tr>
                ) : filteredPrimers.length === 0 ? (
                  <tr>
                    <td colSpan={isLabAdmin ? 9 : 8} className="empty-state">
                      {t('molecular.primers.empty')}
                    </td>
                  </tr>
                ) : (
                  filteredPrimers.map((p) => (
                    <tr key={p.id}>
                      <td className="mono-code">{p.code}</td>
                      <td>
                        <strong>{p.name}</strong>
                        {p.targetGene && (
                          <div className="small-text text-muted">
                            {t('molecular.primers.targetPrefix', { targetGene: p.targetGene })}
                          </div>
                        )}
                      </td>
                      <td>
                        <span className="badge badge-info">
                          {t(ORIENTATION_LABEL_KEYS[p.orientation])}
                        </span>
                      </td>
                      <td className="mono-code small-text mol-seq-cell">
                        {p.modification5 ? `[${p.modification5}]-` : ''}
                        {p.sequence5To3}
                        {p.modification3 ? `-[${p.modification3}]` : ''}
                      </td>
                      <td className="mono-code">{p.lengthBp} bp</td>
                      <td className="mono-code">{p.gcPercent.toFixed(1)}%</td>
                      <td className="mono-code">
                        {p.tmCelsius !== null ? `${p.tmCelsius.toFixed(1)} °C` : '—'}
                      </td>
                      <td className="mono-code small-text">
                        {p.concentrationUm !== null ? `${p.concentrationUm} µM` : '—'}
                      </td>
                      {isLabAdmin && (
                        <td className="col-actions">
                          <div className="sample-row-actions">
                            <button
                              type="button"
                              className="btn-secondary btn-sm"
                              data-testid={`primer-edit-${p.code}`}
                              onClick={() =>
                                setMolEditTarget({
                                  kind: 'primer',
                                  id: p.id,
                                  code: p.code,
                                  name: p.name,
                                  targetGene: p.targetGene ?? '',
                                  notes: p.notes ?? '',
                                })
                              }
                            >
                              {t('adminCrud.actions.edit')}
                            </button>
                            <button
                              type="button"
                              className="ui-btn-danger"
                              data-testid={`primer-delete-${p.code}`}
                              onClick={() =>
                                setMolDeleteTarget({
                                  kind: 'primer',
                                  id: p.id,
                                  label: `${p.code} — ${p.name}`,
                                })
                              }
                            >
                              {t('adminCrud.actions.delete')}
                            </button>
                          </div>
                        </td>
                      )}
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 2: PLASMIDS */}
      {activeTab === 'plasmids' && (
        <div className="section-stack" data-testid="mol-plasmids-panel">
          <div className="filter-grid">
            <input
              type="text"
              className="ui-input filter-grid-search"
              placeholder={t('molecular.plasmids.searchPlaceholder')}
              value={plasmidSearch}
              onChange={(e) => setPlasmidSearch(e.target.value)}
            />
            <select
              className="ui-select"
              value={vectorTypeFilter}
              onChange={(e) => setVectorTypeFilter(e.target.value as PlasmidVectorType | '')}
            >
              <option value="">{t('molecular.plasmids.allVectorTypes')}</option>
              {(Object.entries(VECTOR_TYPE_LABEL_KEYS) as Array<[PlasmidVectorType, MolecularKey]>).map(
                ([k, labelKey]) => (
                  <option key={k} value={k}>
                    {t(labelKey)}
                  </option>
                )
              )}
            </select>
          </div>

          <div className="table-responsive">
            <table className="data-table">
              <thead>
                <tr>
                  <th>{t('molecular.plasmids.colCode')}</th>
                  <th>{t('molecular.plasmids.colNameBackbone')}</th>
                  <th>{t('molecular.plasmids.colVectorType')}</th>
                  <th>{t('molecular.plasmids.colSize')}</th>
                  <th>{t('molecular.plasmids.colResistance')}</th>
                  <th>{t('molecular.plasmids.colPromoterInsert')}</th>
                  <th>{t('molecular.plasmids.colAction')}</th>
                </tr>
              </thead>
              <tbody>
                {loading ? (
                  <tr>
                    <td colSpan={7} className="empty-state">
                      {t('molecular.primers.loading')}
                    </td>
                  </tr>
                ) : filteredPlasmids.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="empty-state">
                      {t('molecular.plasmids.empty')}
                    </td>
                  </tr>
                ) : (
                  filteredPlasmids.map((pl) => (
                    <tr key={pl.id}>
                      <td className="mono-code">{pl.code}</td>
                      <td>
                        <strong>{pl.name}</strong>
                        <div className="small-text text-muted">
                          {pl.backbone
                            ? t('molecular.plasmids.backbonePrefix', { backbone: pl.backbone })
                            : t('molecular.plasmids.backboneNotSpecified')}{' '}
                          ·{' '}
                          {pl.isCircular
                            ? t('molecular.plasmids.circular')
                            : t('molecular.plasmids.linear')}
                        </div>
                      </td>
                      <td>
                        <span className="badge badge-info">
                          {t(VECTOR_TYPE_LABEL_KEYS[pl.vectorType])}
                        </span>
                      </td>
                      <td className="mono-code">
                        {pl.sizeBp ? `${formatNumber(pl.sizeBp)} bp` : '—'}
                      </td>
                      <td>
                        <div className="ui-action-row mol-markers-row">
                          {pl.resistanceMarkers.length > 0 ? (
                            pl.resistanceMarkers.map((m) => (
                              <span key={m} className="badge badge-warning">
                                {m}
                              </span>
                            ))
                          ) : (
                            <span className="small-text text-muted">—</span>
                          )}
                        </div>
                      </td>
                      <td className="small-text">
                        {pl.promoter || '—'}
                        {pl.insertName && (
                          <div className="text-muted">
                            {t('molecular.plasmids.insertPrefix', { insertName: pl.insertName })}
                          </div>
                        )}
                      </td>
                      <td className="col-actions">
                        <div className="sample-row-actions">
                          <button
                            type="button"
                            className="btn-secondary btn-sm"
                            data-testid={`export-fasta-${pl.code}`}
                            disabled={!pl.sequenceText}
                            onClick={() => void handleDownloadPlasmidFasta(pl)}
                          >
                            {t('molecular.plasmids.downloadFastaBtn')}
                          </button>
                          {isLabAdmin && (
                            <>
                              <button
                                type="button"
                                className="btn-secondary btn-sm"
                                data-testid={`plasmid-edit-${pl.code}`}
                                onClick={() =>
                                  setMolEditTarget({
                                    kind: 'plasmid',
                                    id: pl.id,
                                    code: pl.code,
                                    name: pl.name,
                                    backbone: pl.backbone ?? '',
                                    notes: pl.notes ?? '',
                                  })
                                }
                              >
                                {t('adminCrud.actions.edit')}
                              </button>
                              <button
                                type="button"
                                className="ui-btn-danger"
                                data-testid={`plasmid-delete-${pl.code}`}
                                onClick={() =>
                                  setMolDeleteTarget({
                                    kind: 'plasmid',
                                    id: pl.id,
                                    label: `${pl.code} — ${pl.name}`,
                                  })
                                }
                              >
                                {t('adminCrud.actions.delete')}
                              </button>
                            </>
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

      {/* TAB 3: CONSTRUCTS & ENTITY LINKS */}
      {activeTab === 'constructs' && (
        <div className="section-stack" data-testid="mol-constructs-panel">
          <div className="filter-grid">
            <input
              type="text"
              className="ui-input filter-grid-search"
              placeholder={t('molecular.constructs.searchPlaceholder')}
              value={constructSearch}
              onChange={(e) => setConstructSearch(e.target.value)}
            />
            <select
              className="ui-select"
              value={constructStatusFilter}
              onChange={(e) =>
                setConstructStatusFilter(e.target.value as ConstructVerificationStatus | '')
              }
            >
              <option value="">{t('molecular.constructs.allStatuses')}</option>
              {(
                Object.entries(VERIFICATION_STATUS_LABEL_KEYS) as Array<
                  [ConstructVerificationStatus, MolecularKey]
                >
              ).map(([k, labelKey]) => (
                <option key={k} value={k}>
                  {t(labelKey)}
                </option>
              ))}
            </select>
          </div>

          <div className="table-responsive">
            <table className="data-table">
              <thead>
                <tr>
                  <th>{t('molecular.constructs.colCode')}</th>
                  <th>{t('molecular.constructs.colName')}</th>
                  <th>{t('molecular.constructs.colType')}</th>
                  <th>{t('molecular.constructs.colPlasmidPrimers')}</th>
                  <th>{t('molecular.constructs.colTargetSpeciesLocus')}</th>
                  <th>{t('molecular.constructs.colStatus')}</th>
                  <th>{t('molecular.constructs.colLinks')}</th>
                </tr>
              </thead>
              <tbody>
                {loading ? (
                  <tr>
                    <td colSpan={7} className="empty-state">
                      {t('molecular.primers.loading')}
                    </td>
                  </tr>
                ) : filteredConstructs.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="empty-state">
                      {t('molecular.constructs.empty')}
                    </td>
                  </tr>
                ) : (
                  filteredConstructs.map((c) => {
                    const isSelected = selectedConstruct?.id === c.id;
                    return (
                      <tr
                        key={c.id}
                        className={isSelected ? 'selected-row' : undefined}
                        data-testid={`construct-row-${c.code}`}
                      >
                        <td className="mono-code">{c.code}</td>
                        <td>
                          <strong>{c.name}</strong>
                          {c.expectedAmpliconBp && (
                            <div className="small-text text-muted mono-code">
                              {t('molecular.constructs.ampliconPrefix', {
                                bp: c.expectedAmpliconBp,
                              })}
                            </div>
                          )}
                        </td>
                        <td>{t(CONSTRUCT_TYPE_LABEL_KEYS[c.constructType])}</td>
                        <td className="small-text mono-code">
                          {c.plasmidCode ? (
                            <div>
                              {t('molecular.constructs.plasmidPrefix', { code: c.plasmidCode })}
                            </div>
                          ) : null}
                          {c.forwardPrimerCode || c.reversePrimerCode ? (
                            <div>
                              F: {c.forwardPrimerCode || '—'} / R: {c.reversePrimerCode || '—'}
                            </div>
                          ) : null}
                        </td>
                        <td className="small-text">
                          {c.targetSpecies || '—'}
                          {c.targetLocus && <div className="text-muted">{c.targetLocus}</div>}
                        </td>
                        <td>
                          <span className={`badge ${VERIFICATION_STATUS_BADGE[c.verificationStatus]}`}>
                            {t(VERIFICATION_STATUS_LABEL_KEYS[c.verificationStatus])}
                          </span>
                        </td>
                        <td className="col-actions">
                          <div className="sample-row-actions">
                            <button
                              type="button"
                              className="btn-secondary btn-sm"
                              data-testid={`select-construct-${c.code}`}
                              onClick={() => setSelectedConstruct(c)}
                            >
                              {t('molecular.constructs.linksBtn', { count: c.linkCount })}
                            </button>
                            {isLabAdmin && (
                              <>
                                <button
                                  type="button"
                                  className="btn-secondary btn-sm"
                                  data-testid={`construct-edit-${c.code}`}
                                  onClick={() =>
                                    setMolEditTarget({
                                      kind: 'construct',
                                      id: c.id,
                                      code: c.code,
                                      name: c.name,
                                      targetLocus: c.targetLocus ?? '',
                                      notes: c.notes ?? '',
                                    })
                                  }
                                >
                                  {t('adminCrud.actions.edit')}
                                </button>
                                <button
                                  type="button"
                                  className="ui-btn-danger"
                                  data-testid={`construct-delete-${c.code}`}
                                  onClick={() =>
                                    setMolDeleteTarget({
                                      kind: 'construct',
                                      id: c.id,
                                      label: `${c.code} — ${c.name}`,
                                    })
                                  }
                                >
                                  {t('adminCrud.actions.delete')}
                                </button>
                              </>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>

          {selectedConstruct && (
            <div className="ui-card section-stack" data-testid="construct-links-panel">
              <div className="ui-toolbar-row mol-construct-toolbar">
                <div>
                  <span className="mono-code small-text text-muted">{selectedConstruct.code}</span>
                  <h3 className="mol-construct-heading">
                    {t('molecular.links.panelTitle', { name: selectedConstruct.name })}
                  </h3>
                </div>
                {canWrite && (
                  <select
                    aria-label={t('molecular.links.statusSelectAria')}
                    className="ui-select ui-input-sm mol-status-select-auto"
                    value={selectedConstruct.verificationStatus}
                    onChange={(e) =>
                      void handleConstructStatusUpdate(
                        selectedConstruct,
                        e.target.value as ConstructVerificationStatus
                      )
                    }
                  >
                    {(
                      Object.entries(VERIFICATION_STATUS_LABEL_KEYS) as Array<
                        [ConstructVerificationStatus, MolecularKey]
                      >
                    ).map(([k, labelKey]) => (
                      <option key={k} value={k}>
                        {t(labelKey)}
                      </option>
                    ))}
                  </select>
                )}
              </div>

              {canWrite && (
                <form
                  onSubmit={(e) => void handleAddConstructLink(e)}
                  className="ui-subcard section-stack"
                  data-testid="construct-link-form"
                >
                  <div className="form-grid-3">
                    <label className="form-field">
                      <span>{t('molecular.links.targetTypeLabel')}</span>
                      <select
                        className="ui-select"
                        data-testid="link-target-type-select"
                        value={linkForm.targetType}
                        onChange={(e) =>
                          setLinkForm({
                            ...linkForm,
                            targetType: e.target.value as MolecularLinkTargetType,
                            targetId: '',
                          })
                        }
                      >
                        {(
                          Object.entries(LINK_TARGET_LABEL_KEYS) as Array<
                            [MolecularLinkTargetType, MolecularKey]
                          >
                        ).map(([k, labelKey]) => (
                          <option key={k} value={k}>
                            {t(labelKey)}
                          </option>
                        ))}
                      </select>
                    </label>

                    <label className="form-field">
                      <span>{t('molecular.links.targetRecordLabel')}</span>
                      <select
                        required
                        className="ui-select"
                        data-testid="link-target-id-select"
                        value={linkForm.targetId}
                        onChange={(e) => setLinkForm({ ...linkForm, targetId: e.target.value })}
                      >
                        <option value="">{t('molecular.links.selectRecordPlaceholder')}</option>
                        {targetOptions.map((opt) => (
                          <option key={opt.id} value={opt.id}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                    </label>

                    <label className="form-field">
                      <span>{t('molecular.links.linkRoleLabel')}</span>
                      <select
                        className="ui-select"
                        data-testid="link-role-select"
                        value={linkForm.linkRole}
                        onChange={(e) =>
                          setLinkForm({
                            ...linkForm,
                            linkRole: e.target.value as MolecularLinkRole,
                          })
                        }
                      >
                        {(
                          Object.entries(LINK_ROLE_LABEL_KEYS) as Array<
                            [MolecularLinkRole, MolecularKey]
                          >
                        ).map(([k, labelKey]) => (
                          <option key={k} value={k}>
                            {t(labelKey)}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>

                  <div className="ui-action-row-end">
                    <input
                      type="text"
                      className="ui-input mol-link-notes-input"
                      placeholder={t('molecular.links.notesPlaceholder')}
                      value={linkForm.notes}
                      onChange={(e) => setLinkForm({ ...linkForm, notes: e.target.value })}
                    />
                    <button
                      type="submit"
                      className="btn-primary btn-sm"
                      data-testid="add-construct-link-btn"
                      disabled={savingLink || !linkForm.targetId}
                    >
                      {savingLink ? t('molecular.links.addingBtn') : t('molecular.links.addBtn')}
                    </button>
                  </div>
                </form>
              )}

              <div className="table-responsive">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>{t('molecular.links.colType')}</th>
                      <th>{t('molecular.links.colTargetCodeName')}</th>
                      <th>{t('molecular.links.colRole')}</th>
                      <th>{t('molecular.links.colNote')}</th>
                      <th>{t('molecular.links.colAction')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {loadingLinks ? (
                      <tr>
                        <td colSpan={5} className="empty-state">
                          {t('molecular.links.loading')}
                        </td>
                      </tr>
                    ) : constructLinks.length === 0 ? (
                      <tr>
                        <td colSpan={5} className="empty-state">
                          {t('molecular.links.empty')}
                        </td>
                      </tr>
                    ) : (
                      constructLinks.map((lnk) => (
                        <tr key={lnk.id}>
                          <td>
                            <span className="badge badge-info">
                              {t(LINK_TARGET_LABEL_KEYS[lnk.targetType])}
                            </span>
                          </td>
                          <td>
                            <span className="mono-code">{lnk.targetCode || lnk.targetId}</span>
                            {lnk.targetLabel && (
                              <span className="small-text text-muted"> — {lnk.targetLabel}</span>
                            )}
                          </td>
                          <td>
                            <span className="badge badge-neutral">
                              {t(LINK_ROLE_LABEL_KEYS[lnk.linkRole])}
                            </span>
                          </td>
                          <td className="small-text">{lnk.notes || '—'}</td>
                          <td>
                            {canWrite && (
                              <button
                                type="button"
                                className="btn-secondary btn-sm"
                                data-testid={`remove-link-${lnk.id}`}
                                onClick={() => void handleDeleteConstructLink(lnk.id)}
                              >
                                {t('molecular.links.removeBtn')}
                              </button>
                            )}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      {/* NEW PRIMER DRAWER */}
      <Drawer
        open={primerDrawerOpen}
        onClose={() => setPrimerDrawerOpen(false)}
        size="md"
        title={t('molecular.primerDrawer.title')}
        subtitle={t('molecular.primerDrawer.subtitle')}
        footer={
          <div className="ui-action-row-end">
            <button
              type="button"
              className="btn-secondary"
              onClick={() => setPrimerDrawerOpen(false)}
            >
              {t('molecular.primerDrawer.cancelBtn')}
            </button>
            <button
              type="submit"
              form="create-primer-form"
              className="btn-primary"
              data-testid="create-primer-submit-btn"
              disabled={savingPrimer || !livePrimerPreview?.valid}
            >
              {savingPrimer
                ? t('molecular.primerDrawer.savingBtn')
                : t('molecular.primerDrawer.saveBtn')}
            </button>
          </div>
        }
      >
        <form
          id="create-primer-form"
          onSubmit={(e) => void handleCreatePrimer(e)}
          className="section-stack"
        >
          <div className="form-grid-2">
            <label className="form-field">
              <span>{t('molecular.primerDrawer.codeLabel')}</span>
              <input
                type="text"
                required
                className="ui-input"
                data-testid="primer-code-input"
                placeholder={t('molecular.primerDrawer.codePlaceholder')}
                value={primerForm.code}
                onChange={(e) => setPrimerForm({ ...primerForm, code: e.target.value })}
              />
            </label>
            <label className="form-field">
              <span>{t('molecular.primerDrawer.orientationLabel')}</span>
              <select
                className="ui-select"
                value={primerForm.orientation}
                onChange={(e) =>
                  setPrimerForm({
                    ...primerForm,
                    orientation: e.target.value as PrimerOrientation,
                  })
                }
              >
                {(
                  Object.entries(ORIENTATION_LABEL_KEYS) as Array<[PrimerOrientation, MolecularKey]>
                ).map(([k, labelKey]) => (
                  <option key={k} value={k}>
                    {t(labelKey)}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <label className="form-field">
            <span>{t('molecular.primerDrawer.nameLabel')}</span>
            <input
              type="text"
              required
              className="ui-input"
              data-testid="primer-name-input"
              placeholder={t('molecular.primerDrawer.namePlaceholder')}
              value={primerForm.name}
              onChange={(e) => setPrimerForm({ ...primerForm, name: e.target.value })}
            />
          </label>

          <label className="form-field">
            <span>{t('molecular.primerDrawer.sequenceLabel')}</span>
            <textarea
              rows={2}
              required
              className="ui-textarea mono-code"
              data-testid="primer-sequence-input"
              placeholder={t('molecular.primerDrawer.sequencePlaceholder')}
              value={primerForm.sequence5To3}
              onChange={(e) => setPrimerForm({ ...primerForm, sequence5To3: e.target.value })}
            />
          </label>

          {livePrimerPreview && (
            <div
              className={livePrimerPreview.valid ? 'ui-subcard' : 'alert-error small-text'}
              data-testid="primer-live-metrics"
            >
              {livePrimerPreview.valid ? (
                <div className="ui-action-row mol-live-metrics-row">
                  <span>
                    {t('molecular.primerDrawer.metricLength')}{' '}
                    <strong className="mono-code">{livePrimerPreview.lengthBp} bp</strong>
                  </span>
                  <span>
                    {t('molecular.primerDrawer.metricGc')}{' '}
                    <strong className="mono-code">{livePrimerPreview.gcPercent.toFixed(2)}%</strong>
                  </span>
                  <span>
                    {t('molecular.primerDrawer.metricTm')}{' '}
                    <strong className="mono-code">{livePrimerPreview.tmCelsius.toFixed(2)} °C</strong>
                  </span>
                </div>
              ) : (
                <span>
                  {t('molecular.primerDrawer.invalidChars', {
                    chars: livePrimerPreview.invalidChars.join(', '),
                  })}
                </span>
              )}
            </div>
          )}

          <div className="form-grid-2">
            <label className="form-field">
              <span>{t('molecular.primerDrawer.targetGeneLabel')}</span>
              <input
                type="text"
                className="ui-input"
                placeholder={t('molecular.primerDrawer.targetGenePlaceholder')}
                value={primerForm.targetGene}
                onChange={(e) => setPrimerForm({ ...primerForm, targetGene: e.target.value })}
              />
            </label>
            <label className="form-field">
              <span>{t('molecular.primerDrawer.concentrationLabel')}</span>
              <input
                type="number"
                step="0.01"
                min={0}
                className="ui-input"
                value={primerForm.concentrationUm}
                onChange={(e) =>
                  setPrimerForm({ ...primerForm, concentrationUm: e.target.value })
                }
              />
            </label>
          </div>

          <div className="form-grid-2">
            <label className="form-field">
              <span>{t('molecular.primerDrawer.mod5Label')}</span>
              <input
                type="text"
                className="ui-input"
                placeholder={t('molecular.primerDrawer.mod5Placeholder')}
                value={primerForm.modification5}
                onChange={(e) => setPrimerForm({ ...primerForm, modification5: e.target.value })}
              />
            </label>
            <label className="form-field">
              <span>{t('molecular.primerDrawer.mod3Label')}</span>
              <input
                type="text"
                className="ui-input"
                placeholder={t('molecular.primerDrawer.mod3Placeholder')}
                value={primerForm.modification3}
                onChange={(e) => setPrimerForm({ ...primerForm, modification3: e.target.value })}
              />
            </label>
          </div>

          <label className="form-field">
            <span>{t('molecular.primerDrawer.projectLabel')}</span>
            <select
              className="ui-select"
              value={primerForm.projectId}
              onChange={(e) => setPrimerForm({ ...primerForm, projectId: e.target.value })}
            >
              <option value="">{t('molecular.primerDrawer.projectNone')}</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.code} — {p.title}
                </option>
              ))}
            </select>
          </label>

          <label className="form-field">
            <span>{t('molecular.primerDrawer.notesLabel')}</span>
            <textarea
              rows={2}
              className="ui-textarea"
              value={primerForm.notes}
              onChange={(e) => setPrimerForm({ ...primerForm, notes: e.target.value })}
            />
          </label>
        </form>
      </Drawer>

      {/* NEW PLASMID DRAWER */}
      <Drawer
        open={plasmidDrawerOpen}
        onClose={() => setPlasmidDrawerOpen(false)}
        size="lg"
        title={t('molecular.plasmidDrawer.title')}
        subtitle={t('molecular.plasmidDrawer.subtitle')}
        footer={
          <div className="ui-action-row-end">
            <button
              type="button"
              className="btn-secondary"
              onClick={() => setPlasmidDrawerOpen(false)}
            >
              {t('molecular.primerDrawer.cancelBtn')}
            </button>
            <button
              type="submit"
              form="create-plasmid-form"
              className="btn-primary"
              data-testid="create-plasmid-submit-btn"
              disabled={savingPlasmid}
            >
              {savingPlasmid
                ? t('molecular.primerDrawer.savingBtn')
                : t('molecular.plasmidDrawer.saveBtn')}
            </button>
          </div>
        }
      >
        <form
          id="create-plasmid-form"
          onSubmit={(e) => void handleCreatePlasmid(e)}
          className="section-stack"
        >
          {/* Drag & Drop FASTA / GenBank Zone */}
          <div className="ui-subcard section-stack">
            <UiDropzone
              compact
              dropzoneTestId="plasmid-sequence-dropzone"
              inputTestId="plasmid-sequence-file-input"
              inputAriaLabel={t('molecular.plasmidDrawer.fileInputAria')}
              inputAccept=".fasta,.fa,.fna,.gb,.gbk,.txt"
              accept={{
                'text/plain': ['.fasta', '.fa', '.fna', '.gb', '.gbk', '.txt'],
                'application/octet-stream': ['.fasta', '.fa', '.fna', '.gb', '.gbk'],
              }}
              title={t('molecular.plasmidDrawer.importTitle')}
              hint=".fasta, .fa, .fna, .gb, .gbk, .txt"
              selectedFileName={selectedSequenceFileName}
              disabled={parsingSequence}
              onFileSelect={(file) => handleSequenceFileDrop(file)}
            />
            <textarea
              rows={4}
              className="ui-textarea mono-code small-text"
              data-testid="plasmid-raw-sequence-textarea"
              placeholder={t('molecular.plasmidDrawer.rawSeqPlaceholder')}
              value={rawSequenceInput}
              onChange={(e) => setRawSequenceInput(e.target.value)}
            />
            <div className="ui-action-row-end">
              <button
                type="button"
                className="btn-secondary btn-sm"
                data-testid="parse-plasmid-sequence-btn"
                disabled={parsingSequence || !rawSequenceInput.trim()}
                onClick={() => void handleParseSequenceText(rawSequenceInput)}
              >
                {parsingSequence
                  ? t('molecular.plasmidDrawer.parsingBtn')
                  : t('molecular.plasmidDrawer.parseBtn')}
              </button>
            </div>
            {parsedPreview && (
              <div className="small-text text-muted" data-testid="parsed-sequence-summary">
                {t('molecular.plasmidDrawer.summaryFormat')}{' '}
                <strong className="mono-code">{parsedPreview.format.toUpperCase()}</strong> ·{' '}
                {t('molecular.plasmidDrawer.summarySize')}{' '}
                <strong className="mono-code">{formatNumber(parsedPreview.sizeBp)} bp</strong> ·{' '}
                {t('molecular.plasmidDrawer.summaryGc')}{' '}
                <strong className="mono-code">{parsedPreview.gcPercent}%</strong> ·{' '}
                {parsedPreview.isCircular
                  ? t('molecular.plasmids.circular')
                  : t('molecular.plasmids.linear')}
              </div>
            )}
          </div>

          <div className="form-grid-2">
            <label className="form-field">
              <span>{t('molecular.plasmidDrawer.codeLabel')}</span>
              <input
                type="text"
                required
                className="ui-input"
                data-testid="plasmid-code-input"
                placeholder={t('molecular.plasmidDrawer.codePlaceholder')}
                value={plasmidForm.code}
                onChange={(e) => setPlasmidForm({ ...plasmidForm, code: e.target.value })}
              />
            </label>
            <label className="form-field">
              <span>{t('molecular.plasmidDrawer.vectorTypeLabel')}</span>
              <select
                className="ui-select"
                value={plasmidForm.vectorType}
                onChange={(e) =>
                  setPlasmidForm({
                    ...plasmidForm,
                    vectorType: e.target.value as PlasmidVectorType,
                  })
                }
              >
                {(
                  Object.entries(VECTOR_TYPE_LABEL_KEYS) as Array<[PlasmidVectorType, MolecularKey]>
                ).map(([k, labelKey]) => (
                  <option key={k} value={k}>
                    {t(labelKey)}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <label className="form-field">
            <span>{t('molecular.plasmidDrawer.nameLabel')}</span>
            <input
              type="text"
              required
              className="ui-input"
              data-testid="plasmid-name-input"
              value={plasmidForm.name}
              onChange={(e) => setPlasmidForm({ ...plasmidForm, name: e.target.value })}
            />
          </label>

          <div className="form-grid-3">
            <label className="form-field">
              <span>{t('molecular.plasmidDrawer.backboneLabel')}</span>
              <input
                type="text"
                className="ui-input"
                placeholder={t('molecular.plasmidDrawer.backbonePlaceholder')}
                value={plasmidForm.backbone}
                onChange={(e) => setPlasmidForm({ ...plasmidForm, backbone: e.target.value })}
              />
            </label>
            <label className="form-field">
              <span>{t('molecular.plasmidDrawer.sizeLabel')}</span>
              <input
                type="number"
                min={1}
                className="ui-input"
                data-testid="plasmid-size-input"
                value={plasmidForm.sizeBp}
                onChange={(e) => setPlasmidForm({ ...plasmidForm, sizeBp: e.target.value })}
              />
            </label>
            <label className="form-field">
              <span>{t('molecular.plasmidDrawer.hostStrainLabel')}</span>
              <input
                type="text"
                className="ui-input"
                placeholder={t('molecular.plasmidDrawer.hostStrainPlaceholder')}
                value={plasmidForm.hostStrain}
                onChange={(e) => setPlasmidForm({ ...plasmidForm, hostStrain: e.target.value })}
              />
            </label>
          </div>

          <div className="form-grid-2">
            <label className="form-field">
              <span>{t('molecular.plasmidDrawer.promoterLabel')}</span>
              <input
                type="text"
                className="ui-input"
                placeholder={t('molecular.plasmidDrawer.promoterPlaceholder')}
                value={plasmidForm.promoter}
                onChange={(e) => setPlasmidForm({ ...plasmidForm, promoter: e.target.value })}
              />
            </label>
            <label className="form-field">
              <span>{t('molecular.plasmidDrawer.insertNameLabel')}</span>
              <input
                type="text"
                className="ui-input"
                placeholder={t('molecular.plasmidDrawer.insertNamePlaceholder')}
                value={plasmidForm.insertName}
                onChange={(e) => setPlasmidForm({ ...plasmidForm, insertName: e.target.value })}
              />
            </label>
          </div>

          <label className="form-field">
            <span>{t('molecular.plasmidDrawer.resistanceLabel')}</span>
            <input
              type="text"
              className="ui-input"
              placeholder={t('molecular.plasmidDrawer.resistancePlaceholder')}
              value={plasmidForm.resistanceMarkersInput}
              onChange={(e) =>
                setPlasmidForm({ ...plasmidForm, resistanceMarkersInput: e.target.value })
              }
            />
          </label>

          <label className="filter-checkbox-label">
            <input
              type="checkbox"
              checked={plasmidForm.isCircular}
              onChange={(e) => setPlasmidForm({ ...plasmidForm, isCircular: e.target.checked })}
            />
            <span>{t('molecular.plasmidDrawer.circularLabel')}</span>
          </label>

          <label className="form-field">
            <span>{t('molecular.primerDrawer.projectLabel')}</span>
            <select
              className="ui-select"
              value={plasmidForm.projectId}
              onChange={(e) => setPlasmidForm({ ...plasmidForm, projectId: e.target.value })}
            >
              <option value="">{t('molecular.primerDrawer.projectNone')}</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.code} — {p.title}
                </option>
              ))}
            </select>
          </label>
        </form>
      </Drawer>

      {/* NEW CONSTRUCT DRAWER */}
      <Drawer
        open={constructDrawerOpen}
        onClose={() => setConstructDrawerOpen(false)}
        size="md"
        title={t('molecular.constructDrawer.title')}
        subtitle={t('molecular.constructDrawer.subtitle')}
        footer={
          <div className="ui-action-row-end">
            <button
              type="button"
              className="btn-secondary"
              onClick={() => setConstructDrawerOpen(false)}
            >
              {t('molecular.primerDrawer.cancelBtn')}
            </button>
            <button
              type="submit"
              form="create-construct-form"
              className="btn-primary"
              data-testid="create-construct-submit-btn"
              disabled={savingConstruct}
            >
              {savingConstruct
                ? t('molecular.primerDrawer.savingBtn')
                : t('molecular.constructDrawer.saveBtn')}
            </button>
          </div>
        }
      >
        <form
          id="create-construct-form"
          onSubmit={(e) => void handleCreateConstruct(e)}
          className="section-stack"
        >
          <div className="form-grid-2">
            <label className="form-field">
              <span>{t('molecular.constructDrawer.codeLabel')}</span>
              <input
                type="text"
                required
                className="ui-input"
                data-testid="construct-code-input"
                placeholder={t('molecular.constructDrawer.codePlaceholder')}
                value={constructForm.code}
                onChange={(e) => setConstructForm({ ...constructForm, code: e.target.value })}
              />
            </label>
            <label className="form-field">
              <span>{t('molecular.constructDrawer.typeLabel')}</span>
              <select
                className="ui-select"
                value={constructForm.constructType}
                onChange={(e) =>
                  setConstructForm({
                    ...constructForm,
                    constructType: e.target.value as ConstructType,
                  })
                }
              >
                {(
                  Object.entries(CONSTRUCT_TYPE_LABEL_KEYS) as Array<[ConstructType, MolecularKey]>
                ).map(([k, labelKey]) => (
                  <option key={k} value={k}>
                    {t(labelKey)}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <label className="form-field">
            <span>{t('molecular.constructDrawer.nameLabel')}</span>
            <input
              type="text"
              required
              className="ui-input"
              data-testid="construct-name-input"
              value={constructForm.name}
              onChange={(e) => setConstructForm({ ...constructForm, name: e.target.value })}
            />
          </label>

          <label className="form-field">
            <span>{t('molecular.constructDrawer.plasmidLabel')}</span>
            <select
              className="ui-select"
              value={constructForm.plasmidId}
              onChange={(e) => setConstructForm({ ...constructForm, plasmidId: e.target.value })}
            >
              <option value="">{t('molecular.constructDrawer.noneSelected')}</option>
              {plasmids.map((pl) => (
                <option key={pl.id} value={pl.id}>
                  {pl.code} — {pl.name}
                </option>
              ))}
            </select>
          </label>

          <div className="form-grid-2">
            <label className="form-field">
              <span>{t('molecular.constructDrawer.forwardPrimerLabel')}</span>
              <select
                className="ui-select"
                value={constructForm.forwardPrimerId}
                onChange={(e) =>
                  setConstructForm({ ...constructForm, forwardPrimerId: e.target.value })
                }
              >
                <option value="">{t('molecular.constructDrawer.noneSelected')}</option>
                {primers.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.code} ({p.lengthBp} bp)
                  </option>
                ))}
              </select>
            </label>
            <label className="form-field">
              <span>{t('molecular.constructDrawer.reversePrimerLabel')}</span>
              <select
                className="ui-select"
                value={constructForm.reversePrimerId}
                onChange={(e) =>
                  setConstructForm({ ...constructForm, reversePrimerId: e.target.value })
                }
              >
                <option value="">{t('molecular.constructDrawer.noneSelected')}</option>
                {primers.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.code} ({p.lengthBp} bp)
                  </option>
                ))}
              </select>
            </label>
          </div>

          <div className="form-grid-3">
            <label className="form-field">
              <span>{t('molecular.constructDrawer.targetSpeciesLabel')}</span>
              <input
                type="text"
                className="ui-input"
                placeholder={t('molecular.constructDrawer.targetSpeciesPlaceholder')}
                value={constructForm.targetSpecies}
                onChange={(e) =>
                  setConstructForm({ ...constructForm, targetSpecies: e.target.value })
                }
              />
            </label>
            <label className="form-field">
              <span>{t('molecular.constructDrawer.targetLocusLabel')}</span>
              <input
                type="text"
                className="ui-input"
                placeholder={t('molecular.constructDrawer.targetLocusPlaceholder')}
                value={constructForm.targetLocus}
                onChange={(e) =>
                  setConstructForm({ ...constructForm, targetLocus: e.target.value })
                }
              />
            </label>
            <label className="form-field">
              <span>{t('molecular.constructDrawer.expectedAmpliconLabel')}</span>
              <input
                type="number"
                min={1}
                className="ui-input"
                value={constructForm.expectedAmpliconBp}
                onChange={(e) =>
                  setConstructForm({ ...constructForm, expectedAmpliconBp: e.target.value })
                }
              />
            </label>
          </div>

          <label className="form-field">
            <span>{t('molecular.constructDrawer.verificationStatusLabel')}</span>
            <select
              className="ui-select"
              value={constructForm.verificationStatus}
              onChange={(e) =>
                setConstructForm({
                  ...constructForm,
                  verificationStatus: e.target.value as ConstructVerificationStatus,
                })
              }
            >
              {(
                Object.entries(VERIFICATION_STATUS_LABEL_KEYS) as Array<
                  [ConstructVerificationStatus, MolecularKey]
                >
              ).map(([k, labelKey]) => (
                <option key={k} value={k}>
                  {t(labelKey)}
                </option>
              ))}
            </select>
          </label>
        </form>
      </Drawer>

      <Drawer
        open={Boolean(molEditTarget)}
        onClose={() => setMolEditTarget(null)}
        title={t('adminCrud.editDrawer.title')}
        subtitle={t('adminCrud.editDrawer.subtitle')}
        footer={
          <div className="drawer-footer-actions">
            <button
              type="button"
              className="secondary-btn"
              onClick={() => setMolEditTarget(null)}
              disabled={molEditSaving}
            >
              {t('adminCrud.actions.cancel')}
            </button>
            <button
              type="button"
              className="primary-btn"
              data-testid="molecular-edit-save-btn"
              disabled={molEditSaving || !molEditTarget || !molEditTarget.name.trim()}
              onClick={async () => {
                if (!molEditTarget) return;
                setMolEditSaving(true);
                setError(null);
                try {
                  if (molEditTarget.kind === 'primer') {
                    await updateMolecularPrimerApi(molEditTarget.id, {
                      name: molEditTarget.name.trim(),
                      targetGene: molEditTarget.targetGene.trim() || null,
                      notes: molEditTarget.notes.trim() || null,
                    });
                  } else if (molEditTarget.kind === 'plasmid') {
                    await updateMolecularPlasmidApi(molEditTarget.id, {
                      name: molEditTarget.name.trim(),
                      backbone: molEditTarget.backbone.trim() || null,
                      notes: molEditTarget.notes.trim() || null,
                    });
                  } else {
                    await updateMolecularConstructApi(molEditTarget.id, {
                      name: molEditTarget.name.trim(),
                      targetLocus: molEditTarget.targetLocus.trim() || null,
                      notes: molEditTarget.notes.trim() || null,
                    });
                  }
                  setNotice(t('adminCrud.feedback.updated', { label: molEditTarget.code }));
                  setMolEditTarget(null);
                  await loadAll();
                } catch (err) {
                  setError(err instanceof Error ? err.message : t('api.error.requestFailed'));
                } finally {
                  setMolEditSaving(false);
                }
              }}
            >
              {molEditSaving ? t('adminCrud.actions.saving') : t('adminCrud.actions.save')}
            </button>
          </div>
        }
      >
        {molEditTarget && (
          <div className="phase2-drawer-body">
            <label className="field-label">
              <span>{t('adminCrud.fields.name')}</span>
              <input
                type="text"
                className="ui-input"
                value={molEditTarget.name}
                onChange={(e) => setMolEditTarget({ ...molEditTarget, name: e.target.value })}
              />
            </label>
            <label className="field-label">
              <span>{t('adminCrud.fields.notes')}</span>
              <textarea
                className="ui-textarea"
                rows={3}
                value={molEditTarget.notes}
                onChange={(e) => setMolEditTarget({ ...molEditTarget, notes: e.target.value })}
              />
            </label>
          </div>
        )}
      </Drawer>

      <AdminDeleteConfirmDrawer
        open={Boolean(molDeleteTarget)}
        onClose={() => setMolDeleteTarget(null)}
        itemLabel={molDeleteTarget?.label ?? ''}
        testIdPrefix="molecular"
        onConfirmDelete={async (force) => {
          if (!molDeleteTarget) return;
          if (molDeleteTarget.kind === 'primer') {
            await deleteMolecularPrimerApi(molDeleteTarget.id, force);
          } else if (molDeleteTarget.kind === 'plasmid') {
            await deleteMolecularPlasmidApi(molDeleteTarget.id, force);
          } else {
            await deleteMolecularConstructApi(molDeleteTarget.id, force);
            if (selectedConstruct?.id === molDeleteTarget.id) setSelectedConstruct(null);
          }
          setNotice(t('adminCrud.feedback.deleted', { label: molDeleteTarget.label }));
          await loadAll();
        }}
      />
    </div>
  );
};
