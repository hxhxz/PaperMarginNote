export type ApiConfig = {
  baseUrl: string;
  apiKey: string;
  model: string;
};

export type Citation = {
  id?: string;
  sourceLabel?: string;
  text: string;
  section?: string;
  page?: number;
  url?: string;
  kind: 'paper' | 'external';
};

export type ChatMessage = {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  citation?: Citation;
  citations?: Citation[];
  evidenceKind?: 'paper' | 'external' | 'model';
  discarded?: boolean;
  createdAt: number;
};

export type LearningSession = {
  id: string;
  paperId: string;
  paperTitle: string;
  messages: ChatMessage[];
  startedAt: number;
  endedAt: number;
};

export type PaperTextChunk = {
  id: string;
  paperId: string;
  page?: number;
  section?: string;
  sectionId?: string;
  sectionNumber?: string;
  text: string;
};

export type PaperSection = {
  id: string;
  title: string;
  number?: string;
  page?: number;
};

export type ParsedPaper = {
  paperId: string;
  url: string;
  title: string;
  pageCount: number;
  sourceType?: 'pdf' | 'html';
  indexVersion?: number;
  sections?: PaperSection[];
  chunks: PaperTextChunk[];
  parsedAt: number;
};

export type KnowledgeVersion = {
  id: string;
  version: number;
  markdown: string;
  summary: string;
  source: 'auto' | 'manual' | 'restore' | 'import';
  createdAt: number;
};

export type KnowledgeRecord = {
  paperId: string;
  title: string;
  markdown: string;
  updatedAt: number;
  versions: KnowledgeVersion[];
  domain?: string;
  keywords?: string[];
  classifiedAt?: number;
};
