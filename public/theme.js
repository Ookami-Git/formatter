/* ══════════════════════════════════════════════════════════════════════════
   THÈME CLAIR / SOMBRE

   Trois états pour un seul réglage : suivre le système, forcer le clair,
   forcer le sombre. Rien n'est retenu tant que l'utilisateur n'a pas tranché —
   « suivre le système » n'est pas une valeur enregistrée, c'est l'absence de
   valeur. Un poste qui bascule en sombre le soir emmène l'application avec lui.

   Ce fichier est chargé dans le <head>, sans `defer` : l'attribut `data-theme`
   est donc posé sur <html> avant que le corps ne soit peint. Les feuilles de
   style n'ont ainsi qu'un seul sélecteur à connaître (`[data-theme="light"]`),
   et aucune image intermédiaire n'est affichée dans le mauvais thème.
   ══════════════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';

  var KEY = 'app_theme';
  var MEDIA = '(prefers-color-scheme: light)';
  var CYCLE = ['system', 'light', 'dark'];

  var LABELS = {
    system: 'Thème : celui du système',
    light: 'Thème : clair',
    dark: 'Thème : sombre',
  };

  // Le stockage local peut être refusé (navigation privée verrouillée, cookies
  // bloqués) : le thème reste alors celui du système, sans mémoire.
  function readChoice() {
    try {
      var value = window.localStorage.getItem(KEY);
      return value === 'light' || value === 'dark' ? value : 'system';
    } catch (error) {
      return 'system';
    }
  }

  function writeChoice(choice) {
    try {
      if (choice === 'system') window.localStorage.removeItem(KEY);
      else window.localStorage.setItem(KEY, choice);
    } catch (error) {
      /* sans mémoire, le choix ne vaut que pour cette page */
    }
  }

  function systemTheme() {
    return window.matchMedia && window.matchMedia(MEDIA).matches ? 'light' : 'dark';
  }

  var choice = readChoice();

  function resolved() {
    return choice === 'system' ? systemTheme() : choice;
  }

  function paint() {
    document.documentElement.setAttribute('data-theme', resolved());
    if (document.body) render();
    window.dispatchEvent(new CustomEvent('app-theme-changed', {
      detail: { choice: choice, theme: resolved() },
    }));
  }

  /* Le bouton dit l'état courant, pas la cible : c'est l'état qui se lit d'un
     coup d'œil, et le clic suivant se devine par le cycle. */
  function render() {
    var buttons = document.querySelectorAll('[data-theme-toggle]');
    for (var i = 0; i < buttons.length; i++) {
      var button = buttons[i];
      button.setAttribute('data-theme-state', choice);
      button.setAttribute('title', LABELS[choice]);
      button.setAttribute('aria-label', LABELS[choice]);
    }
  }

  function set(next) {
    choice = CYCLE.indexOf(next) === -1 ? 'system' : next;
    writeChoice(choice);
    paint();
  }

  function cycle() {
    set(CYCLE[(CYCLE.indexOf(choice) + 1) % CYCLE.length]);
  }

  paint();

  // Le système change d'avis (bascule automatique au coucher du soleil, réglage
  // du bureau) : seule une préférence non tranchée le suit.
  if (window.matchMedia) {
    var media = window.matchMedia(MEDIA);
    var onSystemChange = function () {
      if (choice === 'system') paint();
    };
    if (media.addEventListener) media.addEventListener('change', onSystemChange);
    else if (media.addListener) media.addListener(onSystemChange);
  }

  document.addEventListener('DOMContentLoaded', function () {
    render();
    document.addEventListener('click', function (event) {
      var button = event.target.closest ? event.target.closest('[data-theme-toggle]') : null;
      if (button) cycle();
    });
  });

  window.AppTheme = {
    get choice() { return choice; },
    get theme() { return resolved(); },
    set: set,
    cycle: cycle,
  };
})();
