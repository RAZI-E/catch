// Only list formats Catch can analyze today. Do not add Twitch, Spotify, Zoom, or file uploads until supported.
export const HERO_WORDS = [
  "YouTube video",
  "podcast",
  "live stream",
  "interview",
  "webinar",
  "lecture",
] as const;

export type HeroWord = (typeof HERO_WORDS)[number];
