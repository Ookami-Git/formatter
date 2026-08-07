/**
 * Rendu lisible d'un patch Git unifié.
 *
 * Le serveur renvoie ce que `git diff` produit : du texte, où l'avant et l'après
 * s'entremêlent ligne à ligne derrière un `-` ou un `+`. Ce module en fait une
 * vue côte à côte — ancienne version à gauche, nouvelle à droite — avec les
 * numéros de ligne d'origine, les portions réellement modifiées surlignées dans
 * la ligne, et les grands passages inchangés résumés en un repère.
 *
 * La vue unifiée reste disponible : elle est plus lisible dans une fenêtre
 * étroite, et le choix est mémorisé d'une publication à l'autre.
 *
 * Usage :
 *   FormatterDiff.render(container, { patch, stat, newFiles });
 *   FormatterDiff.loading(container, 'Calcul des modifications…');
 *   FormatterDiff.clear(container);
 */
(function () {
  const MODE_KEY = 'formatter.diffMode';
  const MODES = ['split', 'unified', 'raw'];

  const STATUS_LABELS = {
    added: 'nouveau fichier',
    deleted: 'supprimé',
    renamed: 'renommé',
    modified: null
  };

  function escapeHtml(value) {
    return String(value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function plural(count, singular, pluralForm) {
    return count > 1 ? pluralForm : singular;
  }

  /* ================================================================ *
   * Analyse du patch
   * ================================================================ */

  /**
   * Découpe un patch unifié en fichiers, et chaque fichier en deux
   * représentations : `rows` (paires avant/après, pour la vue côte à côte) et
   * `unified` (les lignes du patch dans leur ordre d'origine).
   */
  function parsePatch(patch) {
    const files = [];
    let file = null;
    let inHunk = false;
    let oldNum = 0;
    let newNum = 0;
    let removed = [];
    let added = [];

    // Une suite de `-` suivie d'une suite de `+` décrit un même passage réécrit :
    // on apparie les lignes rang par rang, et le surplus d'un côté fait face à
    // du vide de l'autre.
    function flushBlock() {
      if (removed.length === 0 && added.length === 0) return;
      const pairs = Math.max(removed.length, added.length);
      for (let index = 0; index < pairs; index += 1) {
        const before = removed[index] || null;
        const after = added[index] || null;
        const row = { kind: 'row', type: before && after ? 'change' : (before ? 'del' : 'add'), old: before, new: after };
        if (before && after) {
          const inline = inlineSegments(before.text, after.text);
          if (inline) {
            before.segments = inline.old;
            after.segments = inline.new;
          }
        }
        file.rows.push(row);
      }
      removed = [];
      added = [];
    }

    function startFile(oldPath, newPath) {
      flushBlock();
      file = {
        oldPath: oldPath || null,
        newPath: newPath || null,
        status: 'modified',
        additions: 0,
        deletions: 0,
        binary: false,
        rows: [],
        unified: []
      };
      inHunk = false;
      files.push(file);
    }

    String(patch || '').split('\n').forEach(raw => {
      if (raw.startsWith('diff --git ')) {
        const match = raw.match(/^diff --git a\/(.*) b\/(.*)$/);
        startFile(match ? match[1] : null, match ? match[2] : null);
        return;
      }
      if (!file) return;

      if (!inHunk) {
        if (raw.startsWith('new file mode')) { file.status = 'added'; return; }
        if (raw.startsWith('deleted file mode')) { file.status = 'deleted'; return; }
        if (raw.startsWith('rename from ')) { file.status = 'renamed'; file.oldPath = raw.slice(12); return; }
        if (raw.startsWith('rename to ')) { file.status = 'renamed'; file.newPath = raw.slice(10); return; }
        if (raw.startsWith('Binary files') || raw.startsWith('GIT binary patch')) { file.binary = true; return; }
      }

      if (raw.startsWith('@@')) {
        const match = raw.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/);
        if (!match) return;
        flushBlock();

        // Les lignes inchangées que git n'envoie pas : on annonce leur nombre
        // plutôt que de laisser un trou muet entre deux passages.
        const nextOld = Number(match[1]);
        const skipped = inHunk ? nextOld - oldNum : nextOld - 1;
        if (skipped > 0) {
          file.rows.push({ kind: 'gap', skipped, context: match[3].trim() });
          file.unified.push({ kind: 'gap', skipped, context: match[3].trim() });
        }

        oldNum = nextOld;
        newNum = Number(match[2]);
        inHunk = true;
        return;
      }

      if (!inHunk) return;
      if (raw === '' || raw.startsWith('\\')) return; // fin de patch, « No newline at end of file »

      const marker = raw[0];
      const text = raw.slice(1);

      if (marker === '-') {
        const line = { num: oldNum++, text };
        removed.push(line);
        file.deletions += 1;
        file.unified.push({ kind: 'line', type: 'del', old: line, new: null });
        return;
      }
      if (marker === '+') {
        const line = { num: newNum++, text };
        added.push(line);
        file.additions += 1;
        file.unified.push({ kind: 'line', type: 'add', old: null, new: line });
        return;
      }
      if (marker === ' ') {
        flushBlock();
        const before = { num: oldNum++, text };
        const after = { num: newNum++, text };
        file.rows.push({ kind: 'row', type: 'ctx', old: before, new: after });
        file.unified.push({ kind: 'line', type: 'ctx', old: before, new: after });
      }
    });

    flushBlock();
    return files;
  }

  /**
   * Portion réellement modifiée entre deux lignes appariées : on retire le
   * préfixe et le suffixe communs, ramenés à une frontière de mot pour ne pas
   * surligner un demi-mot. Renvoie `null` quand les deux lignes n'ont rien en
   * commun — la ligne entière est alors le changement.
   */
  function inlineSegments(before, after) {
    if (!before || !after) return null;

    const isWord = char => /[\w$]/.test(char);
    const shortest = Math.min(before.length, after.length);

    let start = 0;
    while (start < shortest && before[start] === after[start]) start += 1;

    let endOld = before.length;
    let endNew = after.length;
    while (endOld > start && endNew > start && before[endOld - 1] === after[endNew - 1]) {
      endOld -= 1;
      endNew -= 1;
    }

    if (start === 0 && endOld === before.length && endNew === after.length) return null;

    // Dans un bloc où l'on supprime beaucoup et n'ajoute qu'un peu, les lignes
    // appariées n'ont souvent aucun rapport : elles ne partagent qu'une
    // indentation et un « : ». Surligner ce fond commun laisserait croire à une
    // retouche là où la ligne entière est remplacée — sous ce seuil, on marque
    // donc la ligne entière.
    const common = start + (before.length - endOld);
    if (common < Math.max(before.length, after.length) * 0.25) return null;

    while (start > 0 && isWord(before[start - 1])) start -= 1;
    while (endOld < before.length && isWord(before[endOld])) { endOld += 1; endNew += 1; }

    const build = (text, end) => {
      const segments = [];
      if (start > 0) segments.push({ changed: false, text: text.slice(0, start) });
      if (end > start) segments.push({ changed: true, text: text.slice(start, end) });
      if (end < text.length) segments.push({ changed: false, text: text.slice(end) });
      return segments;
    };

    return { old: build(before, endOld), new: build(after, endNew) };
  }

  /* ================================================================ *
   * Rendu
   * ================================================================ */

  function codeHtml(line) {
    if (!line) return '';
    if (line.segments) {
      return line.segments
        .map(segment => segment.changed
          ? `<mark class="dv-word">${escapeHtml(segment.text)}</mark>`
          : escapeHtml(segment.text))
        .join('');
    }
    return escapeHtml(line.text);
  }

  // Une moitié de ligne : les numéros et le code d'un seul côté. Une ligne
  // ajoutée n'a pas d'avant, une ligne supprimée n'a pas d'après : la moitié
  // manquante reste vide, pour que les deux colonnes restent alignées.
  function cellPair(line, rowType, side) {
    if (!line) return '<td class="dv-num dv-void"></td><td class="dv-code dv-void"></td>';
    const mark = rowType === 'ctx' ? ' ' : (side === 'old' ? '−' : '+');
    const tone = rowType === 'ctx' ? '' : ` ${side === 'old' ? 'dv-del' : 'dv-add'}`;
    return `<td class="dv-num${tone}">${line.num}</td>`
      + `<td class="dv-code${tone}"><span class="dv-mark">${mark}</span>`
      + `<span class="dv-text">${codeHtml(line) || '&#8203;'}</span></td>`;
  }

  function gapHtml(row, columns) {
    const label = `${row.skipped} ${plural(row.skipped, 'ligne inchangée', 'lignes inchangées')}`;
    const context = row.context ? ` <span class="dv-gap-ctx">${escapeHtml(row.context)}</span>` : '';
    return `<tr class="dv-gap"><td colspan="${columns}">⋯ ${label}${context}</td></tr>`;
  }

  function splitBody(file) {
    return file.rows.map(row => {
      if (row.kind === 'gap') return gapHtml(row, 4);
      return `<tr class="dv-row dv-row-${row.type}">`
        + cellPair(row.old, row.type, 'old')
        + cellPair(row.new, row.type, 'new')
        + '</tr>';
    }).join('');
  }

  function unifiedBody(file) {
    return file.unified.map(entry => {
      if (entry.kind === 'gap') return gapHtml(entry, 3);
      const line = entry.old || entry.new;
      const mark = entry.type === 'add' ? '+' : (entry.type === 'del' ? '−' : ' ');
      const tone = entry.type === 'ctx' ? '' : (entry.type === 'add' ? ' dv-add' : ' dv-del');
      return `<tr class="dv-row dv-row-${entry.type}">`
        + `<td class="dv-num${tone}">${entry.old ? entry.old.num : ''}</td>`
        + `<td class="dv-num${tone}">${entry.new ? entry.new.num : ''}</td>`
        + `<td class="dv-code${tone}"><span class="dv-mark">${mark}</span>`
        + `<span class="dv-text">${codeHtml(line) || '&#8203;'}</span></td>`
        + '</tr>';
    }).join('');
  }

  function fileHtml(file, mode) {
    const path = file.newPath || file.oldPath || '(fichier)';
    const renamed = file.status === 'renamed' && file.oldPath && file.oldPath !== file.newPath
      ? `<span class="dv-rename">${escapeHtml(file.oldPath)} →</span> `
      : '';
    const status = STATUS_LABELS[file.status]
      ? `<span class="dv-badge dv-badge-${file.status}">${STATUS_LABELS[file.status]}</span>`
      : '';

    const head = '<div class="dv-file-head">'
      + `<span class="dv-file-path">${renamed}${escapeHtml(path)}</span>`
      + status
      + '<span class="dv-counts">'
      + `<span class="dv-count-add">+${file.additions}</span>`
      + `<span class="dv-count-del">−${file.deletions}</span>`
      + '</span>'
      + '</div>';

    if (file.binary) {
      return `<div class="dv-file">${head}<div class="dv-binary">Fichier binaire : contenu non affiché.</div></div>`;
    }

    const columns = mode === 'split'
      ? '<colgroup><col class="dv-col-num"><col><col class="dv-col-num"><col></colgroup>'
      : '<colgroup><col class="dv-col-num"><col class="dv-col-num"><col></colgroup>';

    const header = mode === 'split'
      ? '<thead><tr><th colspan="2">Avant</th><th colspan="2">Après</th></tr></thead>'
      : '';

    const body = mode === 'split' ? splitBody(file) : unifiedBody(file);

    return '<div class="dv-file">'
      + head
      + `<div class="dv-scroll"><table class="dv-table dv-table-${mode}">${columns}${header}<tbody>${body}</tbody></table></div>`
      + '</div>';
  }

  function storedMode() {
    try {
      const saved = localStorage.getItem(MODE_KEY);
      if (MODES.indexOf(saved) !== -1) return saved;
    } catch (error) { /* stockage indisponible : le défaut suffit */ }
    return window.innerWidth < 820 ? 'unified' : 'split';
  }

  function storeMode(mode) {
    try { localStorage.setItem(MODE_KEY, mode); } catch (error) { /* sans mémoire, tant pis */ }
  }

  const MODE_LABELS = { split: 'Côte à côte', unified: 'Unifié', raw: 'Brut' };

  function toolbarHtml(view, mode) {
    const count = view.files.length;
    const modes = MODES
      .map(name => `<button type="button" class="dv-mode${mode === name ? ' is-active' : ''}"`
        + ` data-mode="${name}">${MODE_LABELS[name]}</button>`)
      .join('');

    return '<div class="dv-toolbar">'
      + `<span class="dv-summary">${count} ${plural(count, 'fichier', 'fichiers')} · `
      + `<span class="dv-count-add">+${view.additions}</span> `
      + `<span class="dv-count-del">−${view.deletions}</span></span>`
      + `<span class="dv-modes">${modes}</span>`
      + '</div>';
  }

  /**
   * Ce que git dit avoir changé, tel qu'il le résume lui-même dans `--stat` :
   * « 2 files changed, 5 insertions(+), 17 deletions(-) ». Sert d'arbitre contre
   * le nombre de lignes réellement affichées.
   */
  function statTotals(stat) {
    if (!stat) return null;
    const insertions = /(\d+) insertions?\(\+\)/.exec(stat);
    const deletions = /(\d+) deletions?\(-\)/.exec(stat);
    if (!insertions && !deletions) return null;
    return {
      additions: insertions ? Number(insertions[1]) : 0,
      deletions: deletions ? Number(deletions[1]) : 0
    };
  }

  /**
   * Un aperçu qui montre moins que ce que git annonce ne doit pas passer pour
   * l'inventaire complet : mieux vaut le dire et renvoyer vers le patch brut.
   */
  function noticeHtml(view) {
    if (view.incomplete) {
      return '<div class="dv-notice"><strong>Aperçu incomplet.</strong> git n\'a pas rendu la totalité '
        + 'du patch : ce qui est affiché ci-dessous ne recense pas toutes les modifications. '
        + 'La publication, elle, écrit bien le fichier complet.</div>';
    }
    const totals = statTotals(view.stat);
    if (totals && (totals.additions !== view.additions || totals.deletions !== view.deletions)) {
      return '<div class="dv-notice"><strong>Aperçu incohérent.</strong> git annonce '
        + `+${totals.additions} −${totals.deletions}, cette vue en affiche `
        + `+${view.additions} −${view.deletions}. La vue <em>Brut</em> montre le patch tel quel.</div>`;
    }
    return '';
  }

  function bodyHtml(view, mode) {
    if (mode === 'raw') {
      const stat = view.stat ? `<pre class="dv-raw dv-raw-stat">${escapeHtml(view.stat)}</pre>` : '';
      return stat + `<pre class="dv-raw">${escapeHtml(view.patch || '')}</pre>`;
    }
    return view.files.map(file => fileHtml(file, mode)).join('');
  }

  function paint(container, view, mode) {
    container.className = 'dv-view';
    container.innerHTML = toolbarHtml(view, mode) + noticeHtml(view) + bodyHtml(view, mode);

    container.querySelectorAll('.dv-mode').forEach(button => {
      button.addEventListener('click', () => {
        const next = button.getAttribute('data-mode');
        if (next === mode) return;
        storeMode(next);
        paint(container, view, next);
      });
    });
  }

  /**
   * Rend le diff dans `container`. `patch` est le patch unifié ; `stat` sert de
   * repli quand le patch est absent, et d'arbitre quand il est là.
   */
  function render(container, result) {
    if (!container) return;
    const data = result || {};
    const files = parsePatch(data.patch);

    if (files.length === 0) {
      if (data.stat) {
        container.className = 'dv-view';
        container.innerHTML = `<pre class="dv-fallback">${escapeHtml(data.stat)}</pre>`;
        return;
      }
      message(container, data.emptyText || '(aucun contenu à afficher)');
      return;
    }

    paint(container, {
      files,
      patch: data.patch,
      stat: data.stat,
      incomplete: !!data.patchIncomplete,
      additions: files.reduce((total, file) => total + file.additions, 0),
      deletions: files.reduce((total, file) => total + file.deletions, 0)
    }, storedMode());
  }

  function message(container, text) {
    if (!container) return;
    container.className = 'dv-view';
    container.innerHTML = `<div class="dv-message">${escapeHtml(text)}</div>`;
  }

  function loading(container, text) {
    if (!container) return;
    container.className = 'dv-view';
    container.innerHTML = '<div class="dv-message"><span class="projects-spinner"></span> '
      + `${escapeHtml(text || 'Chargement…')}</div>`;
  }

  function clear(container) {
    if (!container) return;
    container.className = 'dv-view';
    container.innerHTML = '';
  }

  window.FormatterDiff = { render, message, loading, clear, parsePatch };
})();
