export type ClipType = "story" | "insight" | "opinion" | "lesson" | "funny" | "roast" | "teaching";

export type ViralPillar = "steps" | "tools" | "content_ideas" | "tips_tricks" | "money_business" | "techniques";

export type ExportLayout = "native" | "crop" | "blur" | "square" | "card_white" | "card_dark";

export type ExportResolution = "1080p" | "2k" | "4k";

export interface EditSegment {
  start: number;
  end: number;
  role: "hook" | "body";
  cut_reason?: string;
}

export interface ZoomBeat {
  start: number;
  end: number;
  peak_scale: number;
  mode?: "hook_lock" | "slow_push" | "punch_in";
  release_mode?: "smooth" | "cut";
  reason?: string;
}

export type KeyframeTransition = "smooth" | "ease" | "cut";

export type KeyframeEasing =
  | "linear"
  | "ease_in"
  | "ease_out"
  | "ease_in_out"
  | "expo_out"
  | "spring"
  | "bezier";

export interface PanKeyframe {
  id: string;
  time_sec: number;
  crop_x_ratio: number;
  crop_y_ratio?: number;
  scale?: number;
  transition: KeyframeTransition;
  /** Optional advanced easing curve (After Effects / Premiere Pro Graph Editor) */
  easing?: KeyframeEasing;
  /** Optional custom cubic-Bezier control points [x1, y1, x2, y2] when easing === "bezier" */
  bezier?: [number, number, number, number];
}

export interface CameraTransform {
  x: number;
  y: number;
  scale: number;
}

export interface HookCandidate {
  id: string;
  source_type: "internal_cold_open" | "hook_bank";
  start: number;
  end: number;
  hook_text: string;
  reason?: string;
  rank?: number;
}

export interface ExcisedSpan {
  start: number;
  end: number;
  reason?: string;
  disabled?: boolean;
}

export interface HookBankItem {
  id: string;
  start: number;
  end: number;
  hook_text: string;
  topic_tags?: string[];
  viral_pillars?: ViralPillar[] | string[];
  tier?: "red";
}

export interface MusicGuidance {
  bpm_range?: string;
  mood?: string;
  mix_db?: number;
}

export interface VideoMeta {
  id: string;
  url: string;
  title: string;
  channel: string;
  duration: number;
  thumbnail: string;
  description?: string;
}

export interface Word {
  id?: number;
  word: string;
  start: number;
  end: number;
}

export interface Segment {
  start: number;
  end: number;
  text: string;
  words?: Word[];
}

export interface LearnedSignals {
  total_mult?: number;
  category_mult?: number;
  duration_mult?: number;
  topic_mult?: number;
  exact_mult?: number;
  reasons?: string[];
  summary?: string;
}

export interface Clip {
  id: string;
  start: number;
  end: number;
  core_start?: number;
  core_end?: number;
  context_lead_in?: number;
  context_lead_out?: number;
  duration?: number;
  net_duration?: number;
  title: string;
  headline?: string;
  headline_accent_words?: string[];
  recommended_theme?: "white_practical" | "dark_theory";
  hook: string;
  native_hook?: string;
  type: ClipType;
  reason: string;
  virality_score: number;
  base_virality_score?: number;
  rank_multiplier?: number;
  learned_signals?: LearnedSignals;
  score_breakdown?: {
    hook_strength?: number;
    pillar_compounding?: number;
    shortform_tightness?: number;
    standalone_clarity?: number;
    audience_alignment?: number;
    emotional_delivery?: number;
    emotional_punch?: number;
    flow_delivery?: number;
    pillar_count?: number;
    save_share_score?: number;
    bonus?: number;
    penalty?: number;
    quote_verified?: boolean;
    summary?: string;
  };
  evidence_quote?: string;
  on_screen_text?: string;
  viral_pillars?: string[];
  pillar_count?: number;
  save_share_score?: number;
  tier?: "green" | "orange" | "red";
  is_dense_list?: boolean;
  edit_segments?: EditSegment[];
  excised_spans?: ExcisedSpan[];
  is_stitched?: boolean;
  stitched_hook_enabled?: boolean;
  stitched_hook_source_time?: number;
  stitched_hook_id?: string;
  stitched_hook_text?: string;
  series_group_id?: string;
  series_part?: number;
  series_total?: number;
  music_guidance?: MusicGuidance;
  broll_cues?: string[];
  zoom_cut_timestamps?: number[];
  zoom_beats?: ZoomBeat[];
}

export interface ScanStatus {
  complete: boolean;
  scanned_duration: number;
  total_duration: number;
  chunks_done: number;
  total_chunks: number;
}

export interface Analysis {
  meta: VideoMeta;
  words?: Word[];
  segments: Segment[];
  clips: Clip[];
  hook_bank?: HookBankItem[];
  audience_niche?: string;
  cached_at?: number;
  engine?: string;
  scan_status?: ScanStatus;
}

export interface Step {
  id: "download" | "audio" | "transcribe" | "moments";
  label: string;
  status: "pending" | "running" | "done" | "skipped" | "error";
  started_at?: number | null;
  ended_at?: number | null;
}

export interface JobView {
  id: string;
  done: boolean;
  meta?: VideoMeta | null;
  steps: Step[];
  analysis?: Analysis | null;
  error?: string | null;
  background_scanning?: boolean;
}

export interface RecentItem extends VideoMeta {
  cached_at?: number;
  clip_count?: number;
  top_score?: number;
}

export type SfxRole = "tick" | "typing" | "whoosh" | "riser" | "impact" | "shutter" | "ambient";

export interface AudioAsset {
  asset_id: string;
  filename: string;
  kind: "music" | "sfx";
  category: string;
  role?: SfxRole | string;
  tags: string[];
  duration_sec: number;
  mean_volume_db?: number | null;
  max_volume_db?: number | null;
  size_bytes: number;
  source?: string;
}

export interface AudioLibraryResponse {
  music: AudioAsset[];
  sfx: AudioAsset[];
  audio_dir: string;
  music_dir: string;
  sfx_dir: string;
}

export interface SfxCue {
  id: string;
  asset_id: string;
  filename?: string;
  role?: SfxRole | string;
  time_sec: number;
  volume_db: number;
  source_offset_sec?: number;
  duration_sec?: number;
  max_duration_sec?: number;
  mean_volume_db?: number | null;
  max_volume_db?: number | null;
  muted?: boolean;
  reason?: string;
}

export interface MusicMasterPlan {
  music: {
    asset_id: string | null;
    filename?: string | null;
    volume_db: number;
    fade_in_sec: number;
    fade_out_sec: number;
    reason?: string;
  };
  sfx_cues: SfxCue[];
  empty_library?: boolean;
}

export type BrollTransition = "cut" | "slide_left" | "slide_right" | "zoom_out" | "flash_cut";

export interface FlatPosterConfig {
  enabled: boolean;
  text_color: string;
  scale: number;
  casing: "lowercase" | "as_spoken" | "upper";
  placement: "center_block_left" | "upper_left" | "center";
  reveal: "instant_block" | "word_accumulate";
  tracking_em: number;
}

export interface PosterCard {
  id: string;
  start: number;
  end: number;
  word_ids: number[];
  lines: string[];
  line_word_ids: number[][];
  reason?: string;
}

export interface PosterCardPlan {
  placement_id: string;
  cards: PosterCard[];
  source?: string;
}

export interface BrollAsset {
  asset_id: string;
  video_id: string;
  filename: string;
  label: string;
  tags: string[];
  media_type: "video" | "image";
  duration_sec: number;
  width: number;
  height: number;
  fps: number;
  has_audio: boolean;
  is_plain_background?: boolean;
  background_tone?: "light" | "dark";
  avg_luminance?: number;
  size_bytes: number;
  url: string;
  thumb_url?: string | null;
}

export interface BrollPlacement {
  id: string;
  asset_id: string;
  filename?: string;
  label?: string;
  media_type: "video" | "image";
  is_plain_background?: boolean;
  background_tone?: "light" | "dark";
  avg_luminance?: number;
  flat_poster?: FlatPosterConfig;
  poster_plan?: PosterCardPlan;
  url?: string;
  thumb_url?: string | null;
  timeline_start: number;
  timeline_end: number;
  source_start: number;
  transition: BrollTransition;
  dim_opacity: number;
  mute_audio: boolean;
  reason?: string;
}

export interface HookVariant {
  id: string;
  name: string;
  caption_style: string;
  broll_strategy: "heavy" | "minimal" | "none";
  zoom_strategy: string;
  reason: string;
}

export interface StockCandidate {
  id: string;
  provider: string;
  media_type: "video" | "image";
  title: string;
  thumb_url: string;
  download_url: string;
  width: number;
  height: number;
  duration_sec: number;
  attribution: string;
}

export interface StockScoutShot {
  id: string;
  timeline_start: number;
  timeline_end: number;
  spoken_excerpt: string;
  visual_idea: string;
  media_type: "video" | "image";
  search_query: string;
  fallback_query: string;
  reason: string;
  candidates: StockCandidate[];
}

export type TextAnimationStyle =
  | "default"
  | "flicker_in"
  | "typewriter_slide"
  | "focus_pull"
  | "bounce_pop"
  | "slide_blur"
  | "zoom_slam"
  | "drop_in"
  | "flip_up"
  | "soft_fade";

export type AutoDirectorTheme =
  | "white_minimal_pro"
  | "editorial_expensive"
  | "viral_kinetic_2026"
  | "archival_pioneer";

export interface MotionOverlay {
  id: string;
  type: "speaker_card" | "quote_reveal" | "google_search" | "social_card" | "title_card";
  timeline_start: number;
  timeline_end: number;
  text: string;
  subtext?: string;
  theme: "light" | "dark" | "maroon";
  position?: "left" | "center" | "right";
  pos_x?: number;
  pos_y?: number;
  scale?: number;
  word_timings?: Array<{ word: string; start: number; end: number }>;
  reason?: string;
}




