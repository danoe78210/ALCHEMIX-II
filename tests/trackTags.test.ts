// ALC-330 : tests `node --test` de la normalisation/affichage PURS des tags ID3 des platines —
// repli sur le nom de fichier, replis explicites pour les champs absents, année validée, signalement
// des tags partiels, et résumé consultable au survol (sans ajouter de hauteur à la mise en page).
// Lancement : node --import ./tests/loader.mjs --test tests/trackTags.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { TAG_FALLBACKS, fallbackTitleFromPath, formatTagRows, normalizeTrackTags, tagSummary } from '$lib/utils/trackTags';

test('ALC-330 : tags totalement absents — aucun champ vide, replis explicites, partiels signalés', () => {
  const t = normalizeTrackTags(null);
  assert.equal(t.title, TAG_FALLBACKS.title);
  assert.equal(t.artist, TAG_FALLBACKS.artist);
  assert.equal(t.album, TAG_FALLBACKS.album);
  assert.equal(t.genre, TAG_FALLBACKS.genre);
  assert.equal(t.year, TAG_FALLBACKS.year);
  assert.deepEqual(t.missing, ['title', 'artist', 'album', 'genre', 'year']);
  assert.equal(t.hasCore, false);
  assert.equal(t.titleFromFile, false);
  // Aucun champ ne doit jamais être une chaîne vide ou un tiret muet.
  for (const v of [t.title, t.artist, t.album, t.genre, t.year]) {
    assert.ok(v.trim().length > 0 && v !== '—' && v !== '-', `repli illisible : "${v}"`);
  }
});

test('ALC-330 : titre déduit du nom de fichier quand le tag manque (dossier, extension, préfixe de piste)', () => {
  assert.equal(fallbackTitleFromPath('C:\\Music\\Radiohead - Creep.mp3'), 'Radiohead - Creep');
  assert.equal(fallbackTitleFromPath('/home/dj/Street_Spirit_Fade_Out.flac'), 'Street Spirit Fade Out');
  assert.equal(fallbackTitleFromPath('01 - Creep.mp3'), 'Creep');
  assert.equal(fallbackTitleFromPath('03_Street Spirit.mp3'), 'Street Spirit');
  assert.equal(fallbackTitleFromPath('C:\\m\\07) Karma Police.wav'), 'Karma Police');
  assert.equal(fallbackTitleFromPath('a%20b.mp3'), 'a b');
  assert.equal(fallbackTitleFromPath(''), '');
  assert.equal(fallbackTitleFromPath(null), '');

  const t = normalizeTrackTags({ filePath: 'C:\\Music\\01 - Radiohead - Creep.mp3' });
  assert.equal(t.title, 'Radiohead - Creep', 'le titre de repli remplace un tag vide');
  assert.equal(t.titleFromFile, true);
  assert.ok(t.missing.includes('title'), 'le manque de tag reste signalé malgré le repli');
  assert.ok(tagSummary(t).includes('titre déduit du nom de fichier'));
  // Un titre présent dans les tags PRIME TOUJOURS sur le nom de fichier.
  const tagged = normalizeTrackTags({ title: '  Creep  ', filePath: 'C:\\Music\\zzz.mp3' });
  assert.equal(tagged.title, 'Creep');
  assert.equal(tagged.titleFromFile, false);
});

test('ALC-330 : tags partiels — année validée, espaces nettoyés, identité conservée', () => {
  const t = normalizeTrackTags({
    title: 'Street Spirit (Fade Out)',
    artist: ' Radiohead ',
    album: '',
    genre: '  Alternative   Rock ',
    year: '1997-03-12',
  });
  assert.equal(t.title, 'Street Spirit (Fade Out)');
  assert.equal(t.artist, 'Radiohead');
  assert.equal(t.genre, 'Alternative Rock', 'les espaces multiples sont normalisés');
  assert.equal(t.year, '1997', 'seules 4 années valides sont conservées');
  assert.deepEqual(t.missing, ['album']);
  assert.equal(t.hasCore, true, 'titre + artiste présents → identité complète');

  // Années inexploitables : jamais affichées telles quelles.
  for (const bad of ['97', '', 'abcd', null, undefined, '0000x']) {
    assert.equal(normalizeTrackTags({ title: 'x', year: bad }).year, TAG_FALLBACKS.year, `année acceptée à tort : ${String(bad)}`);
  }
  // Année numérique (ID3 parsé en entier) : acceptée.
  assert.equal(normalizeTrackTags({ title: 'x', year: 1997 }).year, '1997');
});

test('ALC-330 : lignes d’affichage et résumé — mêmes libellés que le tiroir, aucun champ vide', () => {
  const t = normalizeTrackTags({ title: 'Creep', artist: 'Radiohead', album: 'Pablo Honey', genre: 'Rock', year: '1993' });
  const rows = formatTagRows(t);
  assert.deepEqual(rows.map((r) => r.label), ['Artiste', 'Album', 'Genre', 'Année']);
  assert.deepEqual(rows.map((r) => r.value), ['Radiohead', 'Pablo Honey', 'Rock', '1993']);
  assert.ok(rows.every((r) => r.known), 'tous les champs renseignés → aucun repli signalé');
  assert.equal(tagSummary(t), 'Creep • Radiohead • Pablo Honey • Rock • 1993');

  const partial = normalizeTrackTags({ title: 'Creep', filePath: 'C:\\m\\x.mp3' });
  const prows = formatTagRows(partial);
  assert.equal(prows.length, 4, 'toujours 4 lignes : aucune ligne supprimée (mise en page stable)');
  assert.equal(prows[0].known, false, 'artiste replié → signalé');
  assert.ok(tagSummary(partial).includes('tags partiels : artist, album, genre, year'));
});
