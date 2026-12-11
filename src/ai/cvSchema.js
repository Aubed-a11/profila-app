// Garde-fou : on ne fait JAMAIS confiance à la sortie brute du LLM.
// Ce module valide/normalise le JSON de Gemini vers la forme EXACTE attendue par
// loadCV() / initialCVData, et injecte les `id` (uuid) requis par les listes drag & drop.
import { v4 as uuid } from 'uuid';
import { ACTIVITY_TYPES, PROJECT_TYPES } from '@data/initialCVData';
import { CEFR_LEVELS, NATIVE_LEVELS, normalizeLanguage } from '@utils/languageLevel';

const str = (v) => (typeof v === 'string' ? v.trim() : v == null ? '' : String(v));
const bullets = (v) => (Array.isArray(v)
  ? v.map(str).filter(Boolean).map((l) => (l.startsWith('- ') ? l : `- ${l}`)).join('\n')
  : str(v));
const bool = (v) => v === true || v === 'true';

export function normDate(v) {
  const s = str(v);
  if (/^\d{4}-(0[1-9]|1[0-2])$/.test(s)) return s;            // YYYY-MM
  if (/^\d{4}$/.test(s)) return s;                              // YYYY
  const my = s.match(/^(\d{1,2})[-/.](\d{4})$/);               // MM/YYYY
  if (my) return `${my[2]}-${String(my[1]).padStart(2, '0')}`;
  const ym = s.match(/^(\d{4})[-/.](\d{1,2})$/);               // YYYY/MM
  if (ym) return `${ym[1]}-${String(ym[2]).padStart(2, '0')}`;
  return '';
}

export function clampLevel(v) {
  const n = Math.round(Number(v));
  if (Number.isNaN(n)) return 3;
  return Math.min(5, Math.max(1, n));
}

export const normCefr = (v) => (CEFR_LEVELS.includes(str(v).toUpperCase()) ? str(v).toUpperCase() : '');

export function normNativeLevel(v) {
  const s = str(v).toLowerCase();
  if (!s) return '';
  if (/maternelle|natif|native/.test(s)) return 'Langue maternelle';
  if (/bilingue|bilingual/.test(s)) return 'Bilingue';
  return NATIVE_LEVELS.find((n) => n.toLowerCase() === s) || '';
}

// Académique si le projet relève du cursus (PFA, PFE, module, école…), sinon personnel.
export function normProjectType(v, hint = '') {
  const s = str(v).toLowerCase();
  const found = PROJECT_TYPES.find((t) => t.toLowerCase() === s);
  if (found) return found;
  if (/perso/.test(s)) return 'Personnel';
  if (/acad|scolaire|univ/.test(s)) return 'Académique';
  if (/\b(pfa|pfe)\b|module|\bcours\b|[ée]cole|universit|semestre|fin d'ann[ée]e|fin d’ann[ée]e|acad[ée]mique/i.test(hint)) return 'Académique';
  return s || hint ? 'Personnel' : 'Académique';
}

export function normActivityType(v) {
  const s = str(v).toLowerCase();
  const found = ACTIVITY_TYPES.find((t) => t.toLowerCase() === s);
  if (found) return found;
  if (/b[ée]n[ée]vol/.test(s)) return 'Bénévolat';
  if (/\bbde\b|bureau des [ée]tudiants/.test(s)) return 'Bureau des étudiants (BDE)';
  if (/club/.test(s)) return 'Club étudiant';
  if (/association|ong/.test(s)) return 'Association';
  return s ? 'Autre' : 'Association';
}

const arr = (v, mapFn) => (Array.isArray(v) ? v.map(mapFn).filter(Boolean) : []);
const withId = (obj) => ({ id: uuid(), ...obj });

/**
 * Normalise la sortie brute de l'IA en données CV propres (partielles).
 * Ne renvoie que les sections présentes ; loadCV fusionnera avec initialCVData.
 */
export function normalizeParsedCV(raw) {
  if (!raw || typeof raw !== 'object') {
    throw new Error("Format de données IA inattendu.");
  }
  const p = raw.personalInfo || {};

  const out = {
    personalInfo: {
      firstName: str(p.firstName),
      lastName: str(p.lastName),
      title: str(p.title),
      availability: str(p.availability),
      email: str(p.email),
      phone: str(p.phone),
      location: str(p.location),
      website: str(p.website),
      linkedin: str(p.linkedin),
      github: str(p.github),
      photo: '',
      summary: str(p.summary),
    },
    experiences: arr(raw.experiences, (e) =>
      withId({
        company: str(e.company),
        position: str(e.position),
        startDate: normDate(e.startDate),
        endDate: normDate(e.endDate),
        current: bool(e.current),
        location: str(e.location),
        description: bullets(e.description),
        technologies: str(e.technologies),
      })),
    education: arr(raw.education, (e) =>
      withId({
        school: str(e.school),
        degree: str(e.degree),
        field: str(e.field),
        location: str(e.location),
        startDate: normDate(e.startDate),
        endDate: normDate(e.endDate),
        description: bullets(e.description),
      })),
    skills: arr(raw.skills, (s) =>
      str(s.name) ? withId({ name: str(s.name), level: clampLevel(s.level), category: str(s.category) }) : null),
    languages: arr(raw.languages, (l) =>
      str(l.name) ? withId(normalizeLanguage({
        name: str(l.name), level: str(l.level), nativeLevel: normNativeLevel(l.nativeLevel),
        cefrMin: normCefr(l.cefrMin), cefrMax: normCefr(l.cefrMax), label: '', note: str(l.note),
      })) : null),
    projects: arr(raw.projects, (pr) => {
      const description = bullets(pr.description);
      return str(pr.name) ? withId({
        name: str(pr.name), description,
        type: normProjectType(pr.type, `${str(pr.context)} ${str(pr.name)} ${description}`),
        context: str(pr.context),
        url: str(pr.url), technologies: str(pr.technologies),
        startDate: normDate(pr.startDate), endDate: normDate(pr.endDate),
      }) : null;
    }),
    certifications: arr(raw.certifications, (c) =>
      str(c.name) ? withId({
        name: str(c.name), issuer: str(c.issuer), date: normDate(c.date),
        expiryDate: normDate(c.expiryDate), credentialId: str(c.credentialId), url: str(c.url),
      }) : null),
    interests: arr(raw.interests, (i) =>
      str(i.name) ? withId({ name: str(i.name), category: str(i.category) || 'Autre', description: str(i.description) }) : null),
    activities: arr(raw.activities, (a) =>
      (str(a.role) || str(a.organization)) ? withId({
        role: str(a.role), organization: str(a.organization), type: normActivityType(a.type),
        location: str(a.location), startDate: normDate(a.startDate), endDate: normDate(a.endDate),
        current: bool(a.current), description: bullets(a.description),
      }) : null),
    achievements: arr(raw.achievements, (a) =>
      (str(a.title) || str(a.rank)) ? withId({
        title: str(a.title), type: str(a.type) || 'Compétition', rank: str(a.rank),
        competition: str(a.competition), date: normDate(a.date), location: str(a.location),
        description: bullets(a.description),
      }) : null),
  };

  return out;
}

/** Résumé lisible pour l'écran de validation. */
export function summarizeParsedCV(cv) {
  const name = `${cv.personalInfo.firstName} ${cv.personalInfo.lastName}`.trim();
  return {
    name: name || '(nom non détecté)',
    title: cv.personalInfo.title,
    counts: {
      experiences: cv.experiences.length,
      education: cv.education.length,
      skills: cv.skills.length,
      languages: cv.languages.length,
      projects: cv.projects.length,
      certifications: cv.certifications.length,
      achievements: cv.achievements.length,
      activities: cv.activities.length,
    },
  };
}
