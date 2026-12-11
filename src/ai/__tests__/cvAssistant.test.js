import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  normalizeAssistantResponse, applyActionsToCV, buildAssistantContext, toGeminiContents, askAssistant,
} from '../cvAssistant';
import sampleCV from '@data/sampleCV';
import { migrateCV } from '@data/migrateCV';
import { normalizeParsedCV } from '../cvSchema';

const cv = migrateCV({ ...sampleCV, personalInfo: { ...sampleCV.personalInfo, photo: 'data:image/png;base64,AAAA' } });

describe('normalizeAssistantResponse', () => {
  it('garde les actions valides et rejette ids inconnus, champs interdits et non-changements', () => {
    const res = normalizeAssistantResponse({
      reply: 'Voici',
      actions: [
        { type: 'update_personal', fields: { summary: 'Nouveau profil', photo: 'x', hacker: 1 }, reason: 'plus court' },
        { type: 'update_personal', fields: { firstName: 'Amine' } }, // inchangé
        { type: 'update_item', section: 'experiences', id: 'exp-1', fields: { description: ['Fait A', '- Fait B'], startDate: '07/2025', id: 'zzz' } },
        { type: 'update_item', section: 'experiences', id: 'inconnu', fields: { position: 'X' } },
        { type: 'update_item', section: 'meta', id: 'exp-1', fields: { position: 'X' } },
        { type: 'add_item', section: 'skills', item: { name: 'Kubernetes', category: 'DevOps & Outils', level: 9 } },
        { type: 'add_item', section: 'skills', item: { name: 'docker' } }, // doublon (casse ignorée)
        { type: 'add_item', section: 'projects', item: { description: 'sans nom' } },
        { type: 'remove_item', section: 'interests', id: 'int-2' },
        { type: 'reorder_items', section: 'projects', ids: ['proj-2', 'nope'] },
        { type: 'update_design', fields: { density: 'compact', template: 'inexistant', fontScale: 3, hiddenSections: ['interests', 'xxx'] } },
        { type: 'delete_everything' },
        'pas un objet',
      ],
      suggestions: ['a', 'b', 'c', 'd'],
    }, cv);

    expect(res.reply).toBe('Voici');
    expect(res.suggestions).toEqual(['a', 'b', 'c']);
    const types = res.actions.map((a) => a.type);
    expect(types).toEqual(['update_personal', 'update_item', 'add_item', 'remove_item', 'reorder_items', 'update_design']);

    const [personal, item, add, , reorder, design] = res.actions;
    expect(personal.fields).toEqual({ summary: 'Nouveau profil' });
    expect(item.fields).toEqual({ description: '- Fait A\n- Fait B', startDate: '2025-07' });
    expect(add.item).toMatchObject({ name: 'Kubernetes', level: 5, category: 'DevOps & Outils' });
    expect(reorder.ids).toEqual(['proj-2', 'proj-1']);
    expect(design.fields).toEqual({ density: 'compact', fontScale: 1.1, hiddenSections: ['interests'] });
    expect(personal.changes[0]).toMatchObject({ label: 'Profil', after: 'Nouveau profil' });
  });

  it('refuse une réponse qui n’est pas un objet', () => {
    expect(() => normalizeAssistantResponse('texte', cv)).toThrow();
  });
});

describe('langues et projets', () => {
  it("l'assistant règle une plage de niveaux, une précision et le type d'un projet", () => {
    const { actions } = normalizeAssistantResponse({
      actions: [
        { type: 'update_item', section: 'languages', id: 'lang-2', fields: { cefrMin: 'b2', cefrMax: 'C1', note: 'TCF B2', level: 'x' } },
        { type: 'add_item', section: 'languages', item: { name: 'Espagnol', cefrMin: 'A2' } },
        { type: 'add_item', section: 'languages', item: { name: 'Wolof', nativeLevel: 'natif' } },
        { type: 'update_item', section: 'projects', id: 'proj-1', fields: { type: 'perso', context: 'Hackathon' } },
      ],
    }, cv);
    expect(actions[0].fields).toEqual({ cefrMin: 'B2', cefrMax: 'C1', note: 'TCF B2' });
    expect(actions[1].item).toMatchObject({ name: 'Espagnol', cefrMin: 'A2', cefrMax: 'A2' });
    expect(actions[2].item).toMatchObject({ name: 'Wolof', nativeLevel: 'Langue maternelle' });
    expect(actions[3].fields).toEqual({ type: 'Personnel', context: 'Hackathon' });
    expect(actions[3].title).toContain('Projets académiques');
  });

  it("l'import PDF structure les langues et classe les projets", () => {
    const parsed = normalizeParsedCV({
      personalInfo: {},
      languages: [
        { name: 'Anglais', cefrMin: 'B1', cefrMax: 'A2', note: 'en progression' },
        { name: 'Français', level: 'Courant (C1/C2)' },
        { name: 'Arabe', nativeLevel: 'Langue maternelle' },
      ],
      projects: [
        { name: 'KardioMa', type: 'Académique', context: 'PFA' },
        { name: 'Bot Discord', type: 'personnel' },
        { name: 'Mini-projet', description: 'Réalisé dans le module Bases de données' },
      ],
    });
    expect(parsed.languages.map((l) => [l.name, l.nativeLevel, l.cefrMin, l.cefrMax, l.note])).toEqual([
      ['Anglais', '', 'A2', 'B1', 'en progression'],
      ['Français', '', 'C1', 'C2', ''],
      ['Arabe', 'Langue maternelle', '', '', ''],
    ]);
    expect(parsed.projects.map((p) => p.type)).toEqual(['Académique', 'Personnel', 'Académique']);
    expect(parsed.projects[0].context).toBe('PFA');
  });

  it("convertit une description renvoyée en tableau en puces séparées par des retours à la ligne", () => {
    const parsed = normalizeParsedCV({
      personalInfo: {},
      experiences: [{ company: 'ACME', position: 'Dev', description: ['Conçu API', '- Réduit latence de 20 %'] }],
      projects: [{ name: 'App', description: ['Premier point', 'Second point'] }],
    });
    expect(parsed.experiences[0].description).toBe('- Conçu API\n- Réduit latence de 20 %');
    expect(parsed.projects[0].description).toBe('- Premier point\n- Second point');
  });
});

describe('activités parauniversitaires', () => {
  it("l'assistant peut ajouter et modifier une activité (type normalisé)", () => {
    const { actions } = normalizeAssistantResponse({
      actions: [
        { type: 'add_item', section: 'activities', item: { role: 'Trésorier', organization: 'BDE ENIAD', type: 'bde', startDate: '09/2024', current: 'true' } },
        { type: 'update_item', section: 'activities', id: 'act-2', fields: { type: 'bénévole', description: ['Aidé 15 élèves de collège'] } },
        { type: 'add_item', section: 'activities', item: { type: 'Association' } }, // ni rôle ni organisation
      ],
    }, cv);
    expect(actions).toHaveLength(2);
    expect(actions[0].item).toMatchObject({ role: 'Trésorier', type: 'Bureau des étudiants (BDE)', startDate: '2024-09', current: true });
    expect(actions[0].title).toContain('Trésorier · BDE ENIAD');
    expect(actions[1].fields).toEqual({ description: '- Aidé 15 élèves de collège' });

    const next = applyActionsToCV(cv, actions);
    expect(next.activities).toHaveLength(3);
    expect(next.activities.find((a) => a.id === 'act-2').description).toBe('- Aidé 15 élèves de collège');
  });

  it("l'import PDF extrait les activités", () => {
    const parsed = normalizeParsedCV({
      personalInfo: {},
      activities: [
        { role: 'Secrétaire général', organization: 'Horizon Youth', type: 'association', startDate: '2023', current: true },
        { role: '', organization: '', type: 'Club' },
      ],
    });
    expect(parsed.activities).toHaveLength(1);
    expect(parsed.activities[0]).toMatchObject({ role: 'Secrétaire général', type: 'Association', current: true, startDate: '2023' });
    expect(parsed.activities[0].id).toBeTruthy();
  });
});

describe('applyActionsToCV', () => {
  it('applique les actions sans muter le CV source', () => {
    const { actions } = normalizeAssistantResponse({
      actions: [
        { type: 'update_personal', fields: { availability: 'Dès mars 2027' } },
        { type: 'update_item', section: 'experiences', id: 'exp-2', fields: { position: 'Conseiller client' } },
        { type: 'add_item', section: 'certifications', item: { name: 'AWS Cloud Practitioner', issuer: 'AWS' } },
        { type: 'remove_item', section: 'languages', id: 'lang-3' },
        { type: 'reorder_items', section: 'education', ids: ['edu-2'] },
        { type: 'update_design', fields: { sectionTitles: { achievements: 'Algorithmique' } } },
      ],
    }, cv);
    const next = applyActionsToCV(cv, actions);

    expect(next.personalInfo.availability).toBe('Dès mars 2027');
    expect(next.experiences.find((e) => e.id === 'exp-2').position).toBe('Conseiller client');
    expect(next.certifications.at(-1)).toMatchObject({ name: 'AWS Cloud Practitioner', issuer: 'AWS' });
    expect(next.certifications.at(-1).id).toBeTruthy();
    expect(next.languages.map((l) => l.id)).toEqual(['lang-1', 'lang-2']);
    expect(next.education.map((e) => e.id)).toEqual(['edu-2', 'edu-1']);
    expect(next.meta.sectionTitles.achievements).toBe('Algorithmique');
    expect(cv.personalInfo.availability).toBe(sampleCV.personalInfo.availability);
    expect(cv.languages).toHaveLength(3);
  });
});

describe('contexte et historique', () => {
  it("n'envoie pas la photo et conserve les ids", () => {
    const ctx = buildAssistantContext(cv, { pages: 2 });
    expect(JSON.stringify(ctx)).not.toContain('base64');
    expect(ctx.personalInfo.hasPhoto).toBe(true);
    expect(ctx.experiences[0].id).toBe('exp-1');
    expect(ctx.layout.pages).toBe(2);
  });

  it("convertit l'historique en tours Gemini avec le statut des actions", () => {
    const contents = toGeminiContents([
      { role: 'user', text: 'Salut' },
      { role: 'assistant', text: 'Bonjour', actions: [{ type: 'update_personal', title: 'Profil', status: 'appliquée' }] },
      { role: 'error', text: 'boom' },
    ]);
    expect(contents.map((c) => c.role)).toEqual(['user', 'model']);
    expect(contents[1].parts[0].text).toContain('appliquée');
  });

  it("commence toujours par un tour user quand l'historique dépasse 12 messages", () => {
    const history = [];
    for (let i = 1; i <= 6; i += 1) {
      history.push({ role: 'user', text: `Question ${i}` });
      history.push({ role: 'assistant', text: `Réponse ${i}` });
    }
    history.push({ role: 'user', text: 'Question 7' });
    const contents = toGeminiContents(history);
    expect(contents[0].role).toBe('user');
    expect(contents[0].parts[0].text).toBe('Question 2');
    expect(contents.at(-1)).toEqual({ role: 'user', parts: [{ text: 'Question 7' }] });
    expect(contents).toHaveLength(11);
  });
});

describe('askAssistant', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('envoie un dialogue multi-tours avec consignes système et valide la réponse', async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        candidates: [{ content: { parts: [{ text: JSON.stringify({
          reply: 'Profil raccourci.',
          actions: [{ type: 'update_personal', fields: { summary: 'Élève-ingénieur backend Java.' } }],
          suggestions: ['Et mes projets ?'],
        }) }] } }],
      }),
    }));
    vi.stubGlobal('fetch', fetchMock);

    const res = await askAssistant({
      cv, jobText: 'Stage PFE backend Java Spring', pages: 1,
      messages: [{ role: 'user', text: 'Raccourcis mon profil' }],
    });

    expect(res.actions).toHaveLength(1);
    expect(res.suggestions).toEqual(['Et mes projets ?']);
    // Le navigateur passe par le relais serveur, sans aucune clé.
    expect(fetchMock.mock.calls[0][0]).toBe('/api/gemini');
    expect(JSON.stringify(fetchMock.mock.calls[0])).not.toMatch(/key=|x-goog-api-key/);
    const body = JSON.parse(fetchMock.mock.calls[0][1].body).payload;
    expect(body.contents).toEqual([{ role: 'user', parts: [{ text: 'Raccourcis mon profil' }] }]);
    expect(body.systemInstruction.parts[0].text).toContain('Stage PFE backend Java Spring');
    expect(body.systemInstruction.parts[0].text).toContain('"id":"exp-1"');
    expect(body.generationConfig.responseMimeType).toBe('application/json');
  });
});
