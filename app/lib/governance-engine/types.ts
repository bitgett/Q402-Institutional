export type VoteChoice = "For" | "Against" | "Abstain";
export type DimensionRating = "Poor" | "Adequate" | "Good" | "Excellent";

export const DIMENSION_NAMES = [
  "Impact",
  "Feasibility & Alignment",
  "Value & Sustainability",
  "Innovation & Differentiation",
  "Risk & Mitigation",
] as const;

export type DimensionName = (typeof DIMENSION_NAMES)[number];

export interface AnalysisDimension {
  name: DimensionName;
  rating: DimensionRating;
  justification: string;
}

export interface GovernanceAnalysisResult {
  vote_choice: VoteChoice;
  final_reasoning: string;
  dimensions: AnalysisDimension[];
}

/** Weight-based mode: four 0–100 dimension weights + proposal text */
export interface WeightedAnalysisInput {
  Risk_Control: number;
  Decentralization: number;
  Sustainability: number;
  Community_Impact: number;
  Proposal_Content: string;
  language?: string;
  customPrompt?: undefined;
}

/** Legacy persona mode: free-form prompt + proposal text */
export interface CustomPromptAnalysisInput {
  Proposal_Content: string;
  customPrompt: string;
  language?: string;
  Risk_Control?: undefined;
  Decentralization?: undefined;
  Sustainability?: undefined;
  Community_Impact?: undefined;
}

export type AnalysisInput = WeightedAnalysisInput | CustomPromptAnalysisInput;

export interface GovernanceError {
  error: string;
  code: string;
}
