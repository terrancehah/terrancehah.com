'use strict';

const byId = id => document.getElementById(id);
const viewport = byId('viewport');
const board = byId('board');
const topicDialog = byId('topic-dialog');
const compact = matchMedia('(max-width: 40rem)');
const search = byId('search');
const searchWidget = byId('search-widget');
const searchResults = byId('search-results');
const searchOptions = byId('search-options');
const cards = new Map();
const languageUrl = new URL(location.href);
const requestedLanguage = languageUrl.searchParams.get('lang');
let siteLanguage;
let savedLanguage;
try {
  // The whole site's choice, shared with js/site-lang.js, comes first.
  siteLanguage = localStorage.getItem('site-lang');
  savedLanguage = localStorage.getItem('edtech-canvas-language');
} catch {}
const chinese = siteLanguage ? siteLanguage === 'zh' : (requestedLanguage ?? savedLanguage) === 'zh-Hans';
let ui;
const languageSwitch = byId('canvas-language');
const currentLanguage = chinese ? 'zh-Hans' : 'en';
let switchingLanguage = false;

function markLanguage(language) {
  languageSwitch.dataset.active = language;
  for (const option of languageSwitch.querySelectorAll('[data-lang]')) {
    option.setAttribute('aria-pressed', String(option.dataset.lang === language));
  }
}

markLanguage(currentLanguage);
window.addEventListener('pageshow', () => {
  switchingLanguage = false;
  markLanguage(currentLanguage);
});

languageSwitch.addEventListener('click', async event => {
  const next = event.target.closest('[data-lang]')?.dataset.lang;
  if (!next || next === currentLanguage || switchingLanguage) return;
  switchingLanguage = true;
  markLanguage(next);
  const thumb = languageSwitch.querySelector('.language-thumb');
  if (!motion.matches && thumb.animate) {
    const positions = ['translateX(0)', 'translateX(100%)'];
    if (next === 'en') positions.reverse();
    const slide = thumb.animate(
      positions.map(transform => ({ transform })),
      { duration: 200, easing: 'cubic-bezier(.2, .8, .35, 1)' }
    );
    await slide.finished.catch(() => {});
  }
  try {
    localStorage.setItem('edtech-canvas-language', next);
    localStorage.setItem('site-lang', next === 'zh-Hans' ? 'zh' : 'en');
  } catch {}
  const destination = new URL(location.href);
  destination.searchParams.set('lang', next);
  // Reload rather than follow the address: it may already hold this language.
  history.replaceState(history.state, '', destination);
  location.reload();
});
const pointers = new Map();
const motion = matchMedia('(prefers-reduced-motion: reduce)');
let boardWidth = 1560;
const areaWidth = 300;
const areaGap = 100;
let layoutBoard;
const widthAnimations = new WeakMap();

function changeAreaWidth(area, width) {
  const start = area.offsetWidth;
  widthAnimations.get(area)?.cancel();
  if (width) area.style.width = `${width}px`;
  else area.style.removeProperty('width');
  const end = area.offsetWidth;
  if (start === end || motion.matches || !area.animate) return;
  // Measure and frame the final layout before animating its visible width.
  const animation = area.animate(
    [{ width: `${start}px` }, { width: `${end}px` }],
    { duration: 480, easing: 'cubic-bezier(.22, .75, .25, 1)' }
  );
  animation.pause();
  animation.currentTime = animation.effect.getTiming().duration;
  widthAnimations.set(area, animation);
  requestAnimationFrame(() => {
    if (widthAnimations.get(area) !== animation || motion.matches) {
      animation.cancel();
      return;
    }
    animation.currentTime = 0;
    animation.play();
    layoutBoard();
  });
}
let boardHeight = 600;
const camera = { x: 0, y: 0, scale: 1 };
let dragged = false;
let fitted = true;
let activeCard = null;
let overviewCamera = null;
let followingConnection = false;

function draw(animate = false) {
  board.style.transition = animate && !motion.matches ? 'transform 320ms ease-out' : 'none';
  board.style.transform = `translate(${camera.x}px, ${camera.y}px) scale(${camera.scale})`;
}

function fit(animate = false) {
  const scale = Math.min(viewport.clientWidth / boardWidth, viewport.clientHeight / boardHeight, 1);
  Object.assign(camera, {
    scale,
    x: (viewport.clientWidth - boardWidth * scale) / 2,
    y: (viewport.clientHeight - boardHeight * scale) / 2,
  });
  fitted = true;
  draw(animate);
}

function zoom(factor, x = viewport.clientWidth / 2, y = viewport.clientHeight / 2, animate = false) {
  const scale = Math.max(.12, Math.min(2.5, camera.scale * factor));
  const ratio = scale / camera.scale;
  camera.x = x - (x - camera.x) * ratio;
  camera.y = y - (y - camera.y) * ratio;
  camera.scale = scale;
  fitted = false;
  draw(animate);
}

function setExpanded(card, expanded) {
  const { button, wrapper, details } = card.boardView;
  button.setAttribute('aria-expanded', String(expanded));
  if (!expanded) changeAreaWidth(wrapper.closest('.area'));
  details.inert = !expanded;
  details.setAttribute('aria-hidden', String(!expanded));
}

function openCard(card, follow = false) {
  if (activeCard === card && !follow) {
    setExpanded(card, false);
    activeCard = null;
    layoutBoard(false);
    if (overviewCamera) {
      Object.assign(camera, overviewCamera);
      fitted = false;
      draw(true);
    }
    overviewCamera = null;
    return;
  }
  if (!overviewCamera) overviewCamera = { ...camera };
  const closing = activeCard !== card ? activeCard?.boardView : null;
  if (closing) setExpanded(activeCard, false);
  activeCard = card;
  setExpanded(card, true);
  const { button } = card.boardView;
  if (follow) {
    followingConnection = true;
    button.focus({ preventScroll: true });
    followingConnection = false;
  }
  const { wrapper, details } = card.boardView;
  const area = wrapper.closest('.area');
  const above = closing && closing.wrapper.parentElement === area &&
    closing.wrapper.compareDocumentPosition(wrapper) & Node.DOCUMENT_POSITION_FOLLOWING;
  const content = details.querySelector('.card-content');
  const measureHeight = () => button.offsetHeight + content.offsetHeight +
    (wrapper.offsetHeight - wrapper.clientHeight);
  const availableHeight = Math.max(1, viewport.clientHeight - 40);
  const availableWidth = Math.max(1, viewport.clientWidth - 40);
  const widerArea = Math.min(560, Math.floor(availableWidth));
  if (measureHeight() > availableHeight && widerArea > areaWidth) {
    changeAreaWidth(area, widerArea);
  }
  layoutBoard(false);
  const top = area.offsetTop + wrapper.offsetTop - (above ? closing.details.offsetHeight : 0);
  const width = wrapper.offsetWidth;
  const height = measureHeight();
  const widthScale = Math.min(1.1, availableWidth / width);
  const scale = Math.min(widthScale, Math.max(.85, availableHeight / height));
  const centerY = height * scale > availableHeight ? 20 + availableHeight / 2 :
    viewport.clientHeight / 2;
  Object.assign(camera, {
    scale,
    x: viewport.clientWidth / 2 - (area.offsetLeft + wrapper.offsetLeft + width / 2) * scale,
    y: centerY - (top * scale + Math.min(height * scale, availableHeight) / 2),
  });
  fitted = false;
  draw(true);
}

function buildDetails(card, id, reading = false) {
  const details = document.createElement('div');
  details.className = 'card-details';
  details.id = id;
  if (reading) details.classList.add('dialog-details');
  else {
    details.inert = true;
    details.setAttribute('aria-hidden', 'true');
  }
  const clip = document.createElement('div');
  const content = document.createElement('div');
  content.className = 'card-content';
  clip.append(content);
  const copy = document.createElement('p');
  copy.textContent = card.note;
  content.append(copy);
  for (const section of card.sections ?? []) {
    const subheading = document.createElement('h3');
    subheading.className = 'card-section-heading';
    subheading.textContent = section.heading;
    const paragraph = document.createElement('p');
    paragraph.textContent = section.text;
    content.append(subheading, paragraph);
  }
  if (card.sample && !card.classroomExample) {
    const figure = document.createElement('figure');
    const preview = document.createElement('div');
    preview.className = 'artifact-preview';
    preview.textContent = card.sample[1];
    const caption = document.createElement('figcaption');
    caption.textContent = card.sample[0];
    figure.append(preview, caption);
    content.append(figure);
  }
  if (card.reference) {
    const source = document.createElement('a');
    source.href = card.reference.url;
    source.textContent = card.reference.label;
    content.append(source);
  }
  if (card.classroomExample) {
    const context = document.createElement('p');
    context.id = `${id}-example-context`;
    context.textContent = card.classroomExample;
    const button = document.createElement('button');
    button.className = 'example-trigger';
    button.textContent = ui?.classroom ?? 'See my classroom example';
    button.setAttribute('aria-haspopup', 'dialog');
    button.setAttribute('aria-describedby', context.id);
    button.addEventListener('click', () => {
      const dialog = byId('classroom-example');
      dialog.showModal();
      dialog.scrollTop = 0;
    });
    content.append(context, button);
  }
  const related = document.createElement('ul');
  related.setAttribute('aria-label', ui?.related ?? 'Related cards');
  const heading = document.createElement('h3');
  heading.textContent = ui?.related ?? 'Related cards';
  for (const connection of card.related) {
    const target = cards.get(connection.target);
    const item = document.createElement('li');
    const button = document.createElement('button');
    button.textContent = target.title;
    button.addEventListener('click', () => {
      if (reading) showTopic(target);
      else openCard(target, true);
    });
    const description = document.createElement('p');
    description.textContent = target.note;
    description.id = `${id}-description-${target.id}`;
    button.setAttribute('aria-describedby', description.id);
    item.append(description, button);
    related.append(item);
  }
  content.append(heading, related);
  details.append(clip);
  return details;
}

function buildArea(area, index) {
  const section = document.createElement('section');
  section.className = 'area';
  section.dataset.area = area.id;
  section.style.left = `${30 + index * (areaWidth + areaGap)}px`;
  section.style.top = '48px';
  const heading = document.createElement('h2');
  heading.textContent = area.title;
  const description = document.createElement('p');
  description.textContent = area.summary;
  section.append(heading, description);
  area.cards.forEach(card => {
    const wrapper = document.createElement('article');
    wrapper.className = 'card';
    const button = document.createElement('button');
    const details = buildDetails(card, `board-${card.id}`);
    button.className = 'card-toggle';
    button.setAttribute('aria-expanded', 'false');
    button.setAttribute('aria-controls', details.id);
    button.dataset.card = card.id;
    button.textContent = card.title;
    card.boardView = { wrapper, button, details };
    button.addEventListener('click', event => {
      if (!dragged || event.detail === 0) openCard(card);
    });
    button.addEventListener('focus', () => {
      if (followingConnection || !button.matches(':focus-visible')) return;
      const bounds = button.getBoundingClientRect();
      const frame = viewport.getBoundingClientRect();
      if (bounds.left < frame.left || bounds.right > frame.right ||
          bounds.top < frame.top || bounds.bottom > frame.bottom) {
        camera.x += frame.left + frame.width / 2 - (bounds.left + bounds.width / 2);
        camera.y += frame.top + frame.height / 2 - (bounds.top + bounds.height / 2);
        fitted = false;
        draw();
      }
    });
    wrapper.append(button, details);
    section.append(wrapper);
  });
  return section;
}

function selectSearchResult(card) {
  searchResults.hidden = true;
  if (compact.matches) {
    search.focus();
    searchResults.hidden = true;
    showTopic(card);
  } else openCard(card, true);
}

function showSearchResults() {
  const query = search.value.trim().toLowerCase();
  searchResults.hidden = !query;
  if (!query) return;
  const words = query.split(/\s+/);
  const matches = [...cards.values()].map(card => {
    const title = card.title.toLowerCase();
    const sections = (card.sections ?? []).map(section => `${section.heading} ${section.text}`).join(' ');
    const text = `${title} ${card.note} ${sections} ${card.area}`.toLowerCase();
    const rank = title.includes(query) ? 0 : words.every(word => title.includes(word)) ? 1 : 2;
    return { card, rank, matches: words.every(word => text.includes(word)) };
  }).filter(result => result.matches).sort((a, b) => a.rank - b.rank);

  byId('search-count').textContent = matches.length
    ? (ui ? `${matches.length} ${ui.count}` : `${matches.length} ${matches.length === 1 ? 'result' : 'results'}`)
    : (ui?.noResults ?? 'No matching cards.');
  searchOptions.replaceChildren(...matches.map(({ card }) => {
    const item = document.createElement('li');
    const button = document.createElement('button');
    const title = document.createElement('span');
    const area = document.createElement('small');
    title.textContent = card.title;
    area.textContent = card.area;
    button.append(title, area);
    button.addEventListener('click', () => selectSearchResult(card));
    item.append(button);
    return item;
  }));
}

searchOptions.addEventListener('mousedown', event => {
  if (event.target.closest('button')) event.preventDefault();
});
search.addEventListener('focus', showSearchResults);
search.addEventListener('input', showSearchResults);
searchWidget.addEventListener('focusout', event => {
  if (!searchWidget.contains(event.relatedTarget)) searchResults.hidden = true;
});
document.addEventListener('pointerdown', event => {
  if (!searchWidget.contains(event.target)) searchResults.hidden = true;
});
searchWidget.addEventListener('keydown', event => {
  if (event.key === 'Escape' && !searchResults.hidden) {
    event.preventDefault();
    search.focus();
    searchResults.hidden = true;
    return;
  }
  if (!['ArrowDown', 'ArrowUp', 'Enter'].includes(event.key)) return;
  if (searchResults.hidden && event.key !== 'Enter' && event.target === search) showSearchResults();
  if (searchResults.hidden) return;
  const buttons = [...searchOptions.querySelectorAll('button')];
  if (!buttons.length) return;
  if (event.key === 'Enter') {
    if (event.target !== search) return;
    event.preventDefault();
    buttons[0].click();
    return;
  }
  event.preventDefault();
  const index = buttons.indexOf(event.target);
  const next = event.key === 'ArrowDown' ? index + 1 : index < 0 ? buttons.length - 1 : index - 1;
  (buttons[next] ?? search).focus();
});

function point(event) {
  const bounds = viewport.getBoundingClientRect();
  return { x: event.clientX - bounds.left, y: event.clientY - bounds.top };
}

function midpoint(first, second) {
  return { x: (first.x + second.x) / 2, y: (first.y + second.y) / 2 };
}

viewport.addEventListener('pointerdown', event => {
  if (event.target.closest('.canvas-overview')) return;
  if (event.button !== 0 || pointers.size >= 2) return;
  const current = point(event);
  if (!pointers.size) dragged = false;
  pointers.set(event.pointerId, { ...current, start: current });
  if (!event.target.closest('button')) viewport.setPointerCapture(event.pointerId);
});

viewport.addEventListener('pointermove', event => {
  const previous = pointers.get(event.pointerId);
  if (!previous) return;
  const current = point(event);
  const other = [...pointers.entries()].find(([id]) => id !== event.pointerId)?.[1];
  if (!dragged && !other && Math.hypot(current.x - previous.start.x, current.y - previous.start.y) < 5) return;
  dragged = true;
  viewport.setPointerCapture(event.pointerId);
  pointers.set(event.pointerId, { ...current, start: previous.start });
  if (other) {
    const oldDistance = Math.hypot(previous.x - other.x, previous.y - other.y);
    const distance = Math.hypot(current.x - other.x, current.y - other.y);
    const oldCenter = midpoint(previous, other);
    const center = midpoint(current, other);
    if (oldDistance > 0) zoom(distance / oldDistance, oldCenter.x, oldCenter.y);
    camera.x += center.x - oldCenter.x;
    camera.y += center.y - oldCenter.y;
  } else {
    camera.x += current.x - previous.x;
    camera.y += current.y - previous.y;
  }
  fitted = false;
  draw();
});

for (const name of ['pointerup', 'pointercancel', 'lostpointercapture']) {
  window.addEventListener(name, event => pointers.delete(event.pointerId));
}

viewport.addEventListener('wheel', event => {
  event.preventDefault();
  const { x, y } = point(event);
  const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? viewport.clientHeight : 1;
  const distance = Math.max(-150, Math.min(150, event.deltaY * unit));
  zoom(Math.exp(-distance * .0025), x, y);
}, { passive: false });

viewport.addEventListener('keydown', event => {
  if (event.target !== viewport) return;
  if (['+', '=', '-'].includes(event.key)) {
    event.preventDefault();
    zoom(event.key === '-' ? .8 : 1.25, undefined, undefined, true);
    return;
  }
  const moves = { ArrowLeft: [60, 0], ArrowRight: [-60, 0], ArrowUp: [0, 60], ArrowDown: [0, -60] };
  const move = moves[event.key];
  if (!move) return;
  event.preventDefault();
  camera.x += move[0];
  camera.y += move[1];
  fitted = false;
  draw();
});

byId('fit').addEventListener('click', () => fit(true));
new ResizeObserver(() => {
  if (fitted && viewport.clientWidth) fit();
}).observe(viewport);

function buildTopicList(areas) {
  const list = byId('topic-list');
  const nav = document.createElement('nav');
  nav.setAttribute('aria-label', ui?.areas ?? 'Knowledge areas');
  for (const area of areas) {
    const section = document.createElement('section');
    section.id = `topics-${area.id}`;
    section.className = 'area';
    section.dataset.area = area.id;
    const jump = document.createElement('a');
    jump.href = `#${section.id}`;
    jump.textContent = area.title;
    nav.append(jump);
    const heading = document.createElement('h2');
    heading.textContent = area.title;
    const summary = document.createElement('p');
    summary.textContent = area.summary;
    const topics = document.createElement('ul');
    for (const card of area.cards) {
      const item = document.createElement('li');
      item.className = 'card';
      const button = document.createElement('button');
      button.className = 'card-toggle';
      button.setAttribute('aria-haspopup', 'dialog');
      button.textContent = card.title;
      button.addEventListener('click', () => showTopic(card));
      item.append(button);
      topics.append(item);
    }
    section.append(heading, summary, topics);
    list.append(section);
  }
  list.prepend(nav);
  list.hidden = false;
  if (compact.matches && /^#topics-[a-z]+$/.test(location.hash)) {
    byId(location.hash.slice(1))?.scrollIntoView();
  }
}

function showTopic(card) {
  topicDialog.dataset.area = card.areaId;
  byId('topic-title').textContent = card.title;
  byId('topic-content').replaceChildren(buildDetails(card, `topic-${card.id}`, true));
  if (!topicDialog.open) topicDialog.showModal();
  byId('topic-close').focus({ preventScroll: true });
  byId('topic-content').scrollTop = 0;
}

async function loadCanvas() {
  const response = await fetch('edtech-knowledge-canvas.json?v=20261126-3');
  if (!response.ok) throw new Error('Canvas notes could not be loaded.');
  const areas = await response.json();
  if (chinese) {
    const localized = await fetch('edtech-knowledge-canvas.zh-Hans.json?v=20261126-3');
    if (!localized.ok) throw new Error('Canvas translation could not be loaded.');
    const translation = await localized.json();
    ui = translation.ui;
    for (const area of areas) {
      const localizedArea = translation.areas[area.id];
      area.title = localizedArea.title;
      area.summary = localizedArea.summary;
      for (const card of area.cards) {
        const { referenceLabel, ...content } = localizedArea.cards[card.id];
        Object.assign(card, content);
        if (referenceLabel) card.reference.label = referenceLabel;
      }
    }
    document.querySelector('main').lang = 'zh-Hans';
    document.title = ui.title;
    topicDialog.lang = 'zh-Hans';
    document.querySelector('.intro h1').textContent = ui.title;
    document.querySelector('.intro p').textContent = ui.intro;
    byId('search-label').textContent = ui.search;
    search.placeholder = ui.placeholder;
    searchResults.setAttribute('aria-label', ui.results);
    byId('hint').textContent = ui.hint;
    viewport.setAttribute('aria-label', ui.canvas);
    byId('fit').textContent = ui.showAll;
    byId('topic-close').setAttribute('aria-label', ui.close);
    const example = byId('classroom-example');
    example.lang = 'zh-Hans';
    example.querySelectorAll('.example-header span, button, h2, h3, p, dt, dd').forEach((element, index) => {
      element.textContent = ui.example[index];
    });
  }
  for (const area of areas) {
    for (const card of area.cards) {
      card.area = area.title;
      card.areaId = area.id;
      cards.set(card.id, card);
    }
  }
  const topic = new URLSearchParams(location.search).get('topic');
  if (topic !== null && !cards.has(topic)) {
    byId('status').textContent = ui?.notFound ?? 'Topic not found. Browse the available topics below.';
  }
  buildTopicList(areas);
  // Static artwork for the four-stage reading path and the return loop.
  board.innerHTML = `<svg width="1560" height="600" aria-hidden="true">
    <defs><marker id="arrow" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto"><path d="M0 0L8 4L0 8Z" fill="var(--connector)"/></marker></defs>
    <g fill="none" stroke="var(--connector)" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round" marker-end="url(#arrow)">
      <path class="stage-arrow"/><path class="stage-arrow"/><path class="stage-arrow"/>

    </g>
    <path id="return-arrow" fill="none" stroke="var(--connector)" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round" marker-end="url(#arrow)"/>
  </svg>`;
  for (const [index, area] of areas.entries()) {
    board.append(buildArea(area, index));
  }
  const sections = [...board.querySelectorAll('.area')];
  const arrows = [...board.querySelectorAll('.stage-arrow')];
  layoutBoard = (refit = true) => {
    let left = 30;
    const bounds = sections.map(section => {
      section.style.left = `${left}px`;
      const width = section.offsetWidth;
      const bounds = { left, right: left + width, center: left + width / 2,
        top: section.offsetTop, bottom: section.offsetTop + section.offsetHeight };
      left = bounds.right + areaGap;
      return bounds;
    });
    if (!bounds[0].bottom) return;
    arrows.forEach((arrow, index) => {
      const start = bounds[index].right + 12;
      const end = bounds[index + 1].left - 12;
      const y = Math.round((Math.max(bounds[index].top, bounds[index + 1].top) +
        Math.min(bounds[index].bottom, bounds[index + 1].bottom)) / 2);
      arrow.setAttribute('d', `M${start} ${y}H${end}`);
    });
    const first = bounds[0];
    const last = bounds.at(-1);
    const loopY = Math.max(...bounds.map(bound => bound.bottom)) + 48;
    boardWidth = last.right + 30;
    boardHeight = loopY + 32;
    const svg = board.querySelector('svg');
    svg.setAttribute('height', boardHeight);
    svg.setAttribute('width', boardWidth);
    byId('return-arrow').setAttribute('d', `M${last.center} ${last.bottom + 2}V${loopY}H${first.center}V${first.bottom + 2}`);
    if (refit && fitted) fit();
  };
  const layout = new ResizeObserver(() => layoutBoard());
  sections.forEach(section => layout.observe(section));
  byId('controls').hidden = false;
  viewport.hidden = false;
  layoutBoard(false);
  fit();
  if (cards.has(topic)) showTopic(cards.get(topic));
}

loadCanvas().catch(() => {
  byId('status').textContent = ui?.failed ?? (chinese ? '无法加载笔记，请刷新页面重试。' : 'The notes could not load. Reload the page to try again.');
});
