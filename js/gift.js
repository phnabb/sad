/* ==========================================================================
   «Ночной сад»: тап по экрану рождает светящийся цветок.
   Чистый ES6, без библиотек, без текста на экране.
   ========================================================================== */
(() => {
  'use strict';

  /* Лимит одновременно живущих цветов */
  const MAX_FLOWERS = 18;

  /* Палитры с весами: роза 32 %, лилия 26 %, аква 24 %, румянец 18 % */
  const PALETTES = [
    { name: 'flower--rose', weight: 32 },
    { name: 'flower--lilac', weight: 26 },
    { name: 'flower--aqua', weight: 24 },
    { name: 'flower--blush', weight: 18 }
  ];

  /* Цвета искр — те же токены, что в CSS */
  const SPORES = [
    'var(--spore-lilac)',
    'var(--spore-gold)',
    'var(--spore-white)'
  ];

  /* Границы посадки в единицах viewBox (1000 × 1000) */
  const BOUNDS = { minX: 70, maxX: 930, minY: 250, maxY: 930 };

  /* Высота цветка от основания до верхушки ореола, в единицах viewBox */
  const FLOWER_HEIGHT = 244;

  /* Цветок не выше 30 % высоты экрана */
  const FLOWER_MAX_SCREEN_RATIO = 0.3;

  /* Приглашение: цветок расцветает сам, если тапов ещё не было */
  const INVITE = { x: 500, y: 640, delay: 1400 };

  /* Подсказка: радиус внешнего кольца, базовая координата и отступ от низа */
  const HINT_RADIUS = 66;
  const HINT_BASE_Y = 770;
  const HINT_BOTTOM_GAP = 40;

  /* Антиспам: тап ближе 26 единиц и быстрее 70 мс считается драгом */
  const TAP_DISTANCE = 26;
  const TAP_INTERVAL = 70;

  const SVG_NS = 'http://www.w3.org/2000/svg';
  const WEIGHT_SUM = PALETTES.reduce((sum, item) => sum + item.weight, 0);

  let canvas = null;
  let garden = null;
  let sparks = null;
  let hint = null;
  let flowerTpl = null;
  let sparkTpl = null;

  const liveFlowers = [];
  const lastTap = { x: 0, y: 0, t: 0 };
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  let lastPalette = '';
  let started = false;
  let userTapped = false;

  const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
  const random = (min, max) => min + Math.random() * (max - min);

  /* Случайная палитра по весам; подряд одинаковый цвет исключаем */
  function pickPalette() {
    let roll = Math.random() * WEIGHT_SUM;
    let index = 0;

    for (let item = 0; item < PALETTES.length; item += 1) {
      roll -= PALETTES[item].weight;
      if (roll < 0) {
        index = item;
        break;
      }
    }

    if (PALETTES[index].name === lastPalette) {
      index = (index + 1) % PALETTES.length;
    }

    lastPalette = PALETTES[index].name;
    return lastPalette;
  }

  /* Точка события в координатах viewBox, с зажимом внутрь сцены */
  function toPoint(event) {
    const matrix = canvas.getScreenCTM();
    if (!matrix) return null;

    const cursor = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse());
    return {
      x: clamp(cursor.x, BOUNDS.minX, BOUNDS.maxX),
      y: clamp(cursor.y, BOUNDS.minY, BOUNDS.maxY)
    };
  }

  /* Видимая часть сцены в единицах viewBox: из-за preserveAspectRatio="slice"
     по краям она обрезана, поэтому BOUNDS шире реального кадра */
  function visibleBox() {
    const matrix = canvas.getScreenCTM();
    if (!matrix) return null;

    const inverse = matrix.inverse();
    const topLeft = new DOMPoint(0, 0).matrixTransform(inverse);
    const bottomRight = new DOMPoint(window.innerWidth, window.innerHeight).matrixTransform(inverse);

    return {
      minX: Math.min(topLeft.x, bottomRight.x),
      maxX: Math.max(topLeft.x, bottomRight.x),
      minY: Math.min(topLeft.y, bottomRight.y),
      maxY: Math.max(topLeft.y, bottomRight.y)
    };
  }

  /* Нижний safe-area отступ в пикселях (env через временный элемент) */
  function safeBottomOffset() {
    const probe = document.createElement('div');
    probe.style.cssText =
      'position:fixed;left:0;bottom:0;width:0;height:env(safe-area-inset-bottom,0px);' +
      'visibility:hidden;pointer-events:none;';
    document.body.appendChild(probe);
    const offset = probe.getBoundingClientRect().height;
    probe.remove();
    return offset || 0;
  }

  /* Подсказка целиком в кадре: внешнее кольцо не должно срезаться снизу */
  function placeHint() {
    if (!hint || !canvas) return;

    const matrix = canvas.getScreenCTM();
    if (!matrix) return;

    const limit = new DOMPoint(0, window.innerHeight - safeBottomOffset() - HINT_BOTTOM_GAP)
      .matrixTransform(matrix.inverse());
    const dy = limit.y - HINT_RADIUS - HINT_BASE_Y;

    hint.setAttribute('transform', `translate(0 ${dy.toFixed(1)})`);
  }

  /* Удаление узла по завершении конкретной анимации + страховка таймером */
  function removeAfter(node, animationName, fallbackMs, host) {
    const target = host || node;

    const kill = () => {
      clearTimeout(timer);
      node.removeEventListener('animationend', onEnd);
      if (target.parentNode) target.parentNode.removeChild(target);
    };

    const onEnd = (event) => {
      if (event.animationName === animationName) kill();
    };

    const timer = setTimeout(kill, fallbackMs);
    node.addEventListener('animationend', onEnd);
  }

  /* Цветок: клон символа, палитра, размер, translate в единицах viewBox */
  function spawnFlower(point) {
    if (!flowerTpl) return;

    const node = flowerTpl.cloneNode(true);
    node.removeAttribute('id');
    node.classList.add('flower', pickPalette());

    /* Своя фаза покачивания, чтобы цветы не двигались синхронно */
    node.style.setProperty('--sway-delay', `${Math.round(random(0, 1800))}ms`);
    node.style.setProperty('--stem-delay', '0ms');

    garden.appendChild(node);

    /* Ниже по экрану — чуть крупнее, плюс случайная добавка */
    let scale = clamp(0.52 + 0.2 * (point.y / 1000) + random(-0.08, 0.08), 0.5, 0.82);

    /* На широких экранах viewBox растянут по ширине — держим цветок ≤ 30 % высоты */
    const matrix = canvas.getScreenCTM();
    const unitScale = matrix ? (Math.hypot(matrix.a, matrix.b) || 1) : 1;
    if (matrix) {
      const limit = (window.innerHeight * FLOWER_MAX_SCREEN_RATIO) / (FLOWER_HEIGHT * unitScale);
      if (scale > limit) scale = Math.max(0.4, limit);
    }

    /* Боковые края кадра: головка не должна срезаться,
       поэтому основание сдвигаем внутрь видимой области */
    let x = point.x;
    const view = visibleBox();
    if (view) {
      const headRadius = 72 * scale;
      const minX = view.minX + headRadius;
      const maxX = view.maxX - headRadius;
      x = maxX > minX ? clamp(x, minX, maxX) : (view.minX + view.maxX) / 2;
    }

    /* Верх цветка не должен выходить за сцену: считаем по фактическому bbox */
    let y = point.y;
    const bbox = node.getBBox();
    const topEdge = bbox.y * scale + y;
    if (topEdge < 8) y = 8 - bbox.y * scale;

    node.setAttribute('transform',
      `translate(${x.toFixed(1)} ${y.toFixed(1)}) scale(${scale.toFixed(2)})`);

    /* Проверка по экранным координатам: на широких экранах видимая часть
       viewBox обрезана сверху, поэтому сдвигаем цветок вниз, если он срезан */
    const screenTop = node.getBoundingClientRect().top;
    if (screenTop < 0) {
      y -= screenTop / unitScale;
      node.setAttribute('transform',
        `translate(${x.toFixed(1)} ${y.toFixed(1)}) scale(${scale.toFixed(2)})`);
    }

    liveFlowers.push(node);

    prune();
  }

  /* Увядание и удаление старейших, когда превышен лимит */
  function prune() {
    while (liveFlowers.length > MAX_FLOWERS) {
      const oldest = liveFlowers.shift();
      if (!oldest) return;

      oldest.classList.add('flower--wither');
      removeAfter(oldest, 'wither', 1100);
    }
  }

  /* Искры: 6–9 штук, разлёт задаётся --dx / --dy в единицах viewBox */
  function spawnSparks(point) {
    if (!sparkTpl) return;

    const count = 6 + Math.floor(Math.random() * 4);
    const spread = random(0.7, 1.3);

    for (let index = 0; index < count; index += 1) {
      const wrapper = document.createElementNS(SVG_NS, 'g');
      wrapper.setAttribute('transform',
        `translate(${point.x.toFixed(1)} ${point.y.toFixed(1)}) scale(${spread.toFixed(2)})`);

      const spark = sparkTpl.cloneNode(true);
      spark.removeAttribute('id');
      spark.classList.add('spark');
      spark.style.setProperty('--dx', `${Math.round(random(-70, 70))}px`);
      spark.style.setProperty('--dy', `${Math.round(random(-110, -20))}px`);
      spark.style.setProperty('--spore', SPORES[Math.floor(Math.random() * SPORES.length)]);

      wrapper.appendChild(spark);
      sparks.appendChild(wrapper);

      removeAfter(spark, 'spark-fly', 2000, wrapper);
    }

    /* Страховка от мусора при очень частых тапах */
    while (sparks.childElementCount > 90) {
      sparks.firstElementChild.remove();
    }
  }

  /* Вспышка земли: расходящееся кольцо на первом тапе */
  function spawnBurst(point) {
    const ring = document.createElementNS(SVG_NS, 'circle');
    ring.setAttribute('class', 'gift__burst');
    ring.setAttribute('cx', point.x.toFixed(1));
    ring.setAttribute('cy', point.y.toFixed(1));
    ring.setAttribute('r', '24');

    sparks.appendChild(ring);
    removeAfter(ring, 'burst-ring', 700);
  }

  function handlePointerDown(event) {
    if (event.pointerType === 'mouse' && event.button > 0) return;

    const point = toPoint(event);
    if (!point) return;

    const now = event.timeStamp || performance.now();
    const distance = Math.hypot(point.x - lastTap.x, point.y - lastTap.y);
    if (now - lastTap.t < TAP_INTERVAL && distance < TAP_DISTANCE) return;

    lastTap.x = point.x;
    lastTap.y = point.y;
    lastTap.t = now;

    /* Не даём странице скроллиться от жеста на iOS */
    if (event.cancelable) event.preventDefault();

    userTapped = true;

    const isFirstTap = !started;
    if (isFirstTap) {
      started = true;
      document.body.classList.add('gift--started');
    }

    spawnFlower(point);

    /* При уменьшенной анимации искры и вспышку не показываем вовсе */
    if (reducedMotion.matches) return;

    if (isFirstTap) spawnBurst(point);
    spawnSparks(point);
  }

  function init() {
    canvas = document.querySelector('.gift__canvas');
    garden = document.querySelector('.gift__garden');
    sparks = document.querySelector('.gift__sparks');
    hint = document.querySelector('.gift__hint');
    flowerTpl = document.getElementById('flower');
    sparkTpl = document.getElementById('spark');

    if (!canvas || !garden || !sparks || !flowerTpl) return;

    canvas.addEventListener('pointerdown', handlePointerDown, { passive: false });

    /* Подсказка держится у нижнего края на любом соотношении сторон */
    placeHint();
    window.addEventListener('resize', placeHint);
    if (window.visualViewport) {
      window.visualViewport.addEventListener('resize', placeHint);
    }

    /* Безсловесное приглашение: первый цветок расцветает сам */
    setTimeout(() => {
      if (userTapped) return;
      spawnFlower({ x: INVITE.x, y: INVITE.y });
    }, INVITE.delay);
  }

  init();
})();
