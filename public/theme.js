// The theme chooser in the corner of every page. It runs before the page is drawn, so the colours don't flash.
// The choice is kept in this browser. After sign-in, the Studio also keeps it in the person's own Drive.
(() => {
  const LIST = [['classic', 'Basic'], ['santa', "Santa's Night"], ['forest', "Moku's Forest"], ['jester', 'Wild Card']]
  const root = document.documentElement
  const read = (k) => { try { return localStorage.getItem(k) } catch { return null } }
  const write = (k, v) => { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v) } catch { /* private window: it lasts until the page is closed */ } }
  const show = (id) => { root.dataset.theme = LIST.some(([x]) => x === id) ? id : 'classic'; document.querySelectorAll('.themepick select').forEach((s) => { s.value = root.dataset.theme }) }
  show(read('ten-frames-theme'))
  window.tenFramesTheme = {
    now: () => root.dataset.theme,
    /** What was chosen here and isn't in the Drive yet, or null. */
    fresh: () => (read('ten-frames-theme-new') ? root.dataset.theme : null),
    kept: () => write('ten-frames-theme-new', null),
    set: (id) => { show(id); write('ten-frames-theme', root.dataset.theme) },
  }
  document.addEventListener('DOMContentLoaded', () => document.querySelectorAll('.themepick').forEach((box) => {
    const select = document.createElement('select'); select.append(...LIST.map(([id, name]) => new Option(name, id)))
    select.addEventListener('change', () => { window.tenFramesTheme.set(select.value); write('ten-frames-theme-new', '1'); document.dispatchEvent(new Event('themechange')) })
    box.append(select); show(root.dataset.theme)
  }))
})()
