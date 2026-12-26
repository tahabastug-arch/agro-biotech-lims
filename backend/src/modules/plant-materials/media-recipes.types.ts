export type MediaBaseFormula = 'MS' | 'WPM' | 'B5' | 'DKW' | 'N6' | 'custom';

export type MediaIngredientRole =
  | 'basal_salt'
  | 'sugar'
  | 'gelling_agent'
  | 'pgr'
  | 'vitamin'
  | 'antibiotic'
  | 'antioxidant'
  | 'other';

export type MediaAddTiming = 'pre_autoclave' | 'post_autoclave_filter_sterile';

export type MediaBatchStatus =
  | 'prepared'
  | 'in_use'
  | 'exhausted'
  | 'contaminated'
  | 'discarded';

export type ContaminationAgent =
  | 'none'
  | 'bacterial'
  | 'fungal'
  | 'endophytic'
  | 'yeast'
  | 'mixed'
  | 'unknown';

export interface MediaRecipeIngredientInput {
  inventoryItemId?: string | null;
  ingredientName: string;
  role: MediaIngredientRole;
  amountPerLiter: number;
  unitId?: string | null;
  unitText: string;
  stockConcentration?: string | null;
  addTiming?: MediaAddTiming;
  sortOrder?: number;
}

export interface MediaRecipeIngredientItem {
  id: string;
  recipeId: string;
  inventoryItemId: string | null;
  inventoryItemCode: string | null;
  inventoryItemName: string | null;
  ingredientName: string;
  role: MediaIngredientRole;
  amountPerLiter: number;
  unitId: string | null;
  unitText: string;
  stockConcentration: string | null;
  addTiming: MediaAddTiming;
  sortOrder: number;
}

export interface MediaRecipeItem {
  id: string;
  code: string;
  name: string;
  baseFormula: MediaBaseFormula;
  referenceVolumeMl: number;
  targetPh: number | null;
  autoclaveTempC: number;
  autoclaveDurationMin: number;
  gellingAgent: string | null;
  notes: string | null;
  isActive: boolean;
  createdBy: string;
  createdByName: string;
  createdAt: string;
  updatedAt: string;
  batchCount: number;
  ingredients: MediaRecipeIngredientItem[];
}

export interface MediaRecipePreset {
  key: 'MS' | 'WPM' | 'B5';
  suggestedCode: string;
  name: string;
  baseFormula: MediaBaseFormula;
  referenceVolumeMl: number;
  targetPh: number;
  autoclaveTempC: number;
  autoclaveDurationMin: number;
  gellingAgent: string;
  notes: string;
  ingredients: MediaRecipeIngredientInput[];
}

export interface ScaledMediaIngredient {
  ingredientName: string;
  role: MediaIngredientRole;
  inventoryItemId: string | null;
  amountPerLiter: number;
  scaledAmount: number;
  unitId: string | null;
  unitText: string;
  stockConcentration: string | null;
  addTiming: MediaAddTiming;
  sortOrder: number;
}

export interface MediaRecipeScalePreview {
  recipeId: string;
  recipeCode: string;
  recipeName: string;
  baseFormula: MediaBaseFormula;
  referenceVolumeMl: number;
  targetVolumeMl: number;
  scaleFactor: number;
  targetPh: number | null;
  autoclaveTempC: number;
  autoclaveDurationMin: number;
  scaledIngredients: ScaledMediaIngredient[];
}

export interface MediaBatchStockDeductionInput {
  inventoryLotId: string;
  quantity: number;
  unitText?: string | null;
  notes?: string | null;
}

export interface MediaBatchStockUsageItem {
  id: string;
  mediaBatchId: string;
  inventoryLotId: string;
  lotNumber: string;
  inventoryItemId: string;
  inventoryItemCode: string;
  inventoryItemName: string;
  stockMovementId: string;
  deductedQuantity: number;
  unitText: string;
  createdAt: string;
}

export interface MediaBatchItem {
  id: string;
  batchCode: string;
  recipeId: string;
  recipeCode: string;
  recipeName: string;
  baseFormula: MediaBaseFormula;
  preparedVolumeMl: number;
  scaledIngredients: ScaledMediaIngredient[];
  measuredPh: number | null;
  autoclaveTempC: number | null;
  autoclaveDurationMin: number | null;
  autoclaveCycleCode: string | null;
  equipmentId: string | null;
  equipmentCode: string | null;
  equipmentName: string | null;
  preparedBy: string;
  preparedByName: string;
  preparedAt: string;
  expiresAt: string | null;
  status: MediaBatchStatus;
  notes: string | null;
  updatedAt: string;
  cultureCount: number;
  contaminatedCultureCount: number;
  stockUsages: MediaBatchStockUsageItem[];
}

export interface ContaminationAgentBreakdown {
  agent: ContaminationAgent;
  count: number;
  shareOfContaminatedPct: number;
  rateOfTotalPct: number;
}

export interface ContaminationRecipeBreakdown {
  recipeId: string | null;
  recipeCode: string;
  recipeName: string;
  baseFormula: string;
  totalCultures: number;
  contaminatedCultures: number;
  contaminationRatePct: number;
}

export interface ContaminationBatchBreakdown {
  batchId: string | null;
  batchCode: string;
  recipeName: string;
  autoclaveCycleCode: string | null;
  totalCultures: number;
  contaminatedCultures: number;
  contaminationRatePct: number;
}

export interface ContaminationCycleBreakdown {
  cycleCode: string;
  batchCount: number;
  totalCultures: number;
  contaminatedCultures: number;
  contaminationRatePct: number;
}

export interface ContaminationOperatorBreakdown {
  userId: string;
  operatorName: string;
  totalCultures: number;
  contaminatedCultures: number;
  contaminationRatePct: number;
}

export interface ContaminationSubcultureBreakdown {
  subcultureCount: number;
  label: string;
  totalCultures: number;
  contaminatedCultures: number;
  contaminationRatePct: number;
}

export interface ContaminationAnalyticsReport {
  summary: {
    totalCultures: number;
    contaminatedCultures: number;
    cleanCultures: number;
    contaminationRatePct: number;
  };
  byAgent: ContaminationAgentBreakdown[];
  byRecipe: ContaminationRecipeBreakdown[];
  byBatch: ContaminationBatchBreakdown[];
  byAutoclaveCycle: ContaminationCycleBreakdown[];
  byOperator: ContaminationOperatorBreakdown[];
  bySubcultureCount: ContaminationSubcultureBreakdown[];
}
