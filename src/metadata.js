'use strict';

// ---------------------------------------------------------------------------
// Video metadata for the translation prompt.
//
// The prompt tells the model which film/series/episode it is translating (title
// + IMDb id, plus SxxEyy for episodes). The model can then use its own knowledge
// of the story to get gender, formality and character names right.
//
// Stremio itself reads metadata from Cinemeta, so we ask the same service. The
// lookup is best effort: any failure (timeout, 404, network error) is swallowed
// and the caller falls back to a title parsed from the stream filename.
// ---------------------------------------------------------------------------

const DEFAULT_BASE = 'https://v3-cinemeta.strem.io';
const TIMEOUT_MS = 2500;
const MAX_CACHE = 500;

// `${type}:${imdbId}` -> base title ("Name (year)") or null.
const cache = new Map();

// Tokens that mark the end of the title in a release filename.
const RELEASE_TAG = /^(?:[xh]26[45]|hevc|avc|1080p|720p|2160p|480p|4k|uhd|bluray|blu-ray|bdrip|brrip|webrip|web-dl|webdl|web|hdrip|dvdrip|dvdscr|hdtv|pdtv|hdts|proper|repack|extended|remastered|remux|multi|dual|subs?|hdr|dv|atmos|aac|ac3|eac3|dts|ddp?5[.\s]?1|10bit|8bit)$/i;
const YEAR_TOKEN = /^(?:\((19|20)\d{2}\)|(19|20)\d{2})$/;

function formatBaseTitle(meta) {
  if (!meta || typeof meta.name !== 'string' || !meta.name.trim()) return null;
  const name = meta.name.trim();
  const year = /(?:19|20)\d{2}/.exec(String(meta.releaseInfo || ''));
  return year ? `${name} (${year[0]})` : name;
}

function episodeSuffix(season, episode) {
  if (!Number.isInteger(season) || !Number.isInteger(episode)) return '';
  return ` S${String(season).padStart(2, '0')}E${String(episode).padStart(2, '0')}`;
}

async function baseTitleFor(mediaType, imdbId) {
  const key = `${mediaType}:${imdbId}`;
  if (cache.has(key)) return cache.get(key);

  const base = String(process.env.CINEMETA_BASE || DEFAULT_BASE).replace(/\/+$/, '');
  let title = null;
  try {
    const res = await fetch(`${base}/meta/${mediaType}/${encodeURIComponent(imdbId)}.json`, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (res.ok) {
      const body = await res.json();
      title = formatBaseTitle(body && body.meta);
    }
  } catch (e) { /* no title; the prompt falls back to the IMDb id */ }

  // Cache misses (including failures) too: a dead metadata service must not
  // add a timeout to every subtitle-list request.
  cache.set(key, title);
  if (cache.size > MAX_CACHE) cache.delete(cache.keys().next().value);
  return title;
}

// title: 'Inception (2010)' | 'Breaking Bad (2008) S01E01' | null
async function lookupTitle({ imdbId, type, season, episode } = {}) {
  if (!imdbId) return null;
  const mediaType = type === 'series' ? 'series' : 'movie';
  const baseTitle = await baseTitleFor(mediaType, imdbId);
  if (!baseTitle) return null;
  return `${baseTitle}${episodeSuffix(season, episode)}`;
}

// Best-effort title from a stream filename, e.g.
// "The.Matrix.1999.1080p.BluRay.x264-GROUP.mkv" -> "The Matrix (1999)".
function titleFromFilename(fileName) {
  const base = String(fileName || '').split(/[\\/]/).pop().replace(/\.[a-z0-9]{2,4}$/i, '');
  if (!base) return null;
  const tokens = base.split(/[.\s_]+/).filter(Boolean);
  const kept = [];
  let year = '';
  for (const raw of tokens) {
    const token = raw.replace(/^\[+|\]+$/g, '');
    if (!token) continue;
    const yearMatch = YEAR_TOKEN.exec(token);
    // A leading year can be part of the title ("1917"), so only treat a year
    // as the release year once the title has started.
    if (yearMatch && kept.length) {
      year = yearMatch[0].replace(/[()]/g, '');
      break;
    }
    if (RELEASE_TAG.test(token)) break;
    if (token.length > 60) break;
    kept.push(token);
  }
  if (!kept.length) return null;
  const title = kept.join(' ');
  return year ? `${title} (${year})` : title;
}

module.exports = { lookupTitle, titleFromFilename };
