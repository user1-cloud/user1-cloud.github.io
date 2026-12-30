<script lang="ts">
  import { onMount } from 'svelte';
  import { t, type MessageKey } from '@/i18n';

  interface TargetInfo {
    state: 'arrow' | 'link' | 'signal' | 'section' | 'enter' | 'menu' | 'toggle' | 'select';
    label: string;
  }

  interface SnapTarget extends TargetInfo {
    el: HTMLElement;
    rect: DOMRect;
  }

  const STATE_ACTION: Record<TargetInfo['state'], MessageKey> = {
    arrow: 'cursor.action.open',
    link: 'cursor.action.open',
    signal: 'cursor.action.signal',
    section: 'cursor.action.section',
    enter: 'cursor.action.enter',
    menu: 'cursor.action.menu',
    toggle: 'cursor.action.toggle',
    select: 'cursor.action.select',
  };

  const TRAIL_COUNT = 6;
  const SNAP_ZONE = 26;
  const TARGET_SELECTOR =
    'a[href], button:not([disabled]), [role="button"], [role="menuitem"], [role="menuitemcheckbox"], [role="switch"], [data-cursor]';

  let rootEl = $state<HTMLDivElement | null>(null);
  let enabled = $state(false);

  function classify(el: HTMLElement): TargetInfo {
    const explicit = el.dataset.cursor;
    const dataLabel = el.dataset.cursorLabel?.trim();
    const fallbackState: TargetInfo['state'] =
      explicit === 'signal'
        ? 'signal'
        : explicit === 'link'
          ? 'link'
          : el.classList.contains('rail__link')
            ? 'section'
            : el.classList.contains('pill')
              ? 'enter'
              : el.classList.contains('qm__trigger')
                ? 'menu'
                : el.getAttribute('role') === 'menuitemcheckbox' ||
                    el.getAttribute('role') === 'switch' ||
                    el.getAttribute('aria-pressed') !== null
                  ? 'toggle'
                  : el.matches('a[href]') || el.getAttribute('role') === 'menuitem'
                    ? 'link'
                    : el.matches('button')
                      ? 'arrow'
                      : 'select';

    let label = dataLabel;
    if (!label) {
      const railTitle = el.classList.contains('rail__link') ? el.getAttribute('title') : null;
      const text = el.querySelector('.qm__label')?.textContent?.trim() || el.textContent?.trim();
      const aria = el.getAttribute('aria-label')?.trim();
      label =
        railTitle || aria || (text ? text.slice(0, 18) : '') || t(STATE_ACTION[fallbackState]);
    }
    return { state: fallbackState, label };
  }

  onMount(() => {
    if (!rootEl) return;
    const root = rootEl;
    const reticle = root.querySelector<HTMLElement>('[data-cursor-reticle]')!;
    const snapbox = root.querySelector<HTMLElement>('[data-cursor-snapbox]')!;
    const locator = root.querySelector<HTMLElement>('[data-cursor-locator]')!;
    const modeEl = root.querySelector<HTMLElement>('[data-cursor-mode]')!;
    const coordsEl = root.querySelector<HTMLElement>('[data-cursor-coords]')!;
    const polarEl = root.querySelector<HTMLElement>('[data-cursor-polar]')!;
    const axisX = root.querySelector<HTMLElement>('[data-cursor-axis-x]')!;
    const axisY = root.querySelector<HTMLElement>('[data-cursor-axis-y]')!;
    const trailEls = Array.from(root.querySelectorAll<HTMLElement>('[data-cursor-trail]'));
    const mirrorEl = root.querySelector<HTMLElement>('[data-cursor-mirror]')!;
    let mirroredMarkup = '';

    /** Mirror the snapped control's own glyph so cursor and button icons match. */
    function syncMirror(el: HTMLElement | null) {
      let svg: SVGElement | null = null;
      if (el && !el.dataset.cursor && el.matches('.tool, .qm__trigger, button, .channel')) {
        svg = el.querySelector<SVGElement>('svg');
      }
      const markup = svg ? svg.outerHTML : '';
      if (markup === mirroredMarkup) return;
      mirroredMarkup = markup;
      root.classList.toggle('is-mirrored', Boolean(markup));
      mirrorEl.innerHTML = markup;
    }

    const media = window.matchMedia('(hover: hover) and (pointer: fine)');
    let active = false;
    let rafId = 0;
    let lastTime = performance.now();
    let visible = false;
    let pressed = false;

    let rawX = window.innerWidth * 0.5;
    let rawY = window.innerHeight * 0.5;
    let dotX = rawX;
    let dotY = rawY;
    let started = false;

    let targets: SnapTarget[] = [];
    let currentSnap: SnapTarget | null = null;
    /** Magnetic lock onto a beacon projected on the canvas (from Stage). */
    let beaconSnap: { x: number; y: number; state: 'select' | 'link' } | null = null;
    let currentState = 'default';
    let currentModeText = '';
    let currentSnapshot: SnapTarget | null = null;
    let rectsDirty = true;
    let lastRectRefresh = 0;
    let lastHudUpdate = 0;
    let swallowClickUntil = 0;
    let locatorWidth = 120;
    let locatorHeight = 26;
    let stageEl: HTMLElement | null = null;
    let stageRect: { left: number; top: number; width: number; height: number } | null = null;
    let stageRectDirty = true;
    let locatorObserver: ResizeObserver | null = null;
    let lastReticleTransform = '';
    let lastAxisXTransform = '';
    let lastAxisYTransform = '';
    let lastLocatorTransform = '';
    let lastSnapboxTransform = '';
    let lastSnapboxSize = '';
    let lastCoordsText = '';
    let lastPolarText = '';
    const trailTransforms = Array.from({ length: TRAIL_COUNT }, () => '');

    const trail = Array.from({ length: TRAIL_COUNT }, () => ({ x: dotX, y: dotY }));

    /** Measure the locator only when its label or size changes, never per frame. */
    function measureLocator() {
      const w = locator.offsetWidth;
      const h = locator.offsetHeight;
      if (w > 0) locatorWidth = w;
      if (h > 0) locatorHeight = h;
    }

    function collectTargets(): SnapTarget[] {
      const result: SnapTarget[] = [];
      const nodes = document.querySelectorAll<HTMLElement>(TARGET_SELECTOR);
      for (const el of nodes) {
        if (
          el.closest('.obs-cursor') ||
          el.closest('[inert]') ||
          el.getAttribute('aria-disabled') === 'true'
        ) {
          continue;
        }
        const rect = el.getBoundingClientRect();
        if (rect.width < 6 || rect.height < 6) continue;
        if (
          rect.right < -4 ||
          rect.bottom < -4 ||
          rect.left > window.innerWidth + 4 ||
          rect.top > window.innerHeight + 4
        ) {
          continue;
        }
        result.push({ el, rect, ...classify(el) });
      }
      return result;
    }

    function findSnap(x: number, y: number): { target: SnapTarget; x: number; y: number } | null {
      let best: SnapTarget | null = null;
      let bestDist = Infinity;
      let bestArea = Infinity;
      for (const target of targets) {
        const r = target.rect;
        const dx = x < r.left ? r.left - x : x > r.right ? x - r.right : 0;
        const dy = y < r.top ? r.top - y : y > r.bottom ? y - r.bottom : 0;
        const dist = Math.hypot(dx, dy);
        if (dist > SNAP_ZONE) continue;
        const area = r.width * r.height;
        if (dist < bestDist - 0.5 || (Math.abs(dist - bestDist) <= 0.5 && area < bestArea)) {
          best = target;
          bestDist = dist;
          bestArea = area;
        }
      }
      if (!best) return null;
      const r = best.rect;
      const small = r.width <= 200 && r.height <= 70;
      if (small) {
        return { target: best, x: r.left + r.width * 0.5, y: r.top + r.height * 0.5 };
      }
      return {
        target: best,
        x: Math.min(Math.max(x, r.left + 14), r.right - 14),
        y: Math.min(Math.max(y, r.top + 14), r.bottom - 14),
      };
    }

    function updateHud(
      now: number,
      snapInfo: { state: TargetInfo['state']; label: string; el: HTMLElement | null } | null,
    ) {
      const modeText = snapInfo ? snapInfo.label : t('cursor.locator');
      if (modeText !== currentModeText) {
        currentModeText = modeText;
        modeEl.textContent = modeText;
        measureLocator();
      }
      const nextState = snapInfo ? snapInfo.state : 'default';
      if (nextState !== currentState) {
        currentState = nextState;
        root.dataset.state = nextState;
      }
      syncMirror(snapInfo?.el ?? null);
      if (now - lastHudUpdate > 40) {
        lastHudUpdate = now;
        const px = Math.max(0, Math.round(rawX));
        const py = Math.max(0, Math.round(rawY));
        const coordsText = `X ${String(px).padStart(4, '0')} · Y ${String(py).padStart(4, '0')}`;
        if (coordsText !== lastCoordsText) {
          lastCoordsText = coordsText;
          coordsEl.textContent = coordsText;
        }
        if (!stageEl || !stageEl.isConnected) {
          stageEl = document.querySelector<HTMLElement>('.stage');
          stageRect = null;
          stageRectDirty = true;
        }
        if (stageRectDirty || !stageRect) {
          const host = stageEl?.getBoundingClientRect();
          stageRect = host
            ? { left: host.left, top: host.top, width: host.width, height: host.height }
            : null;
          stageRectDirty = false;
        }
        const originX = stageRect ? stageRect.left + stageRect.width * 0.5 : window.innerWidth * 0.5;
        const originY = stageRect ? stageRect.top + stageRect.height * 0.5 : window.innerHeight * 0.5;
        const dx = rawX - originX;
        const dy = rawY - originY;
        const range =
          Math.hypot(dx, dy) / Math.max(320, Math.min(window.innerWidth, window.innerHeight));
        let angle = Math.round((Math.atan2(dy, dx) * 180) / Math.PI);
        if (angle < 0) angle += 360;
        const polarText = `R ${range.toFixed(2)} · AZ ${String(angle).padStart(3, '0')}°`;
        if (polarText !== lastPolarText) {
          lastPolarText = polarText;
          polarEl.textContent = polarText;
        }
      }
    }

    function frame(now: number) {
      rafId = 0;
      if (!active || !visible) return;
      const dt = Math.min(0.04, Math.max(0.001, (now - lastTime) / 1000));
      lastTime = now;

      const dirty = rectsDirty;
      const refreshEvery = dirty ? 64 : 160;
      if (now - lastRectRefresh >= refreshEvery) {
        targets = collectTargets();
        rectsDirty = false;
        lastRectRefresh = now;
      }

      const domSnap = findSnap(rawX, rawY);
      currentSnap = domSnap?.target ?? null;
      // Magnetic beacon snap only takes over when no DOM control is closer:
      // buttons and links keep their normal pull, the open canvas pulls to the beacon.
      const magnetic = !domSnap && beaconSnap ? beaconSnap : null;
      const snapInfo = domSnap
        ? {
            x: domSnap.x,
            y: domSnap.y,
            state: domSnap.target.state,
            label: domSnap.target.label,
            el: domSnap.target.el,
          }
        : magnetic
          ? {
              x: magnetic.x,
              y: magnetic.y,
              state: magnetic.state,
              label: t(
                magnetic.state === 'link' ? 'cursor.action.open' : 'cursor.action.beacon',
              ),
              el: null,
            }
          : null;
      const targetX = snapInfo ? snapInfo.x : rawX;
      const targetY = snapInfo ? snapInfo.y : rawY;

      const ease = 1 - Math.exp(-dt * (snapInfo ? 20 : 28));
      dotX += (targetX - dotX) * ease;
      dotY += (targetY - dotY) * ease;

      const trailEase = 1 - Math.exp(-dt * 13);
      let leadX = dotX;
      let leadY = dotY;
      for (let i = 0; i < trail.length; i += 1) {
        const point = trail[i]!;
        point.x += (leadX - point.x) * trailEase;
        point.y += (leadY - point.y) * trailEase;
        leadX = point.x;
        leadY = point.y;
        const el = trailEls[i];
        if (el) {
          const transform = `translate3d(${point.x - 2}px, ${point.y - 2}px, 0)`;
          if (transform !== trailTransforms[i]) {
            trailTransforms[i] = transform;
            el.style.transform = transform;
          }
        }
      }

      const reticleTransform = `translate3d(${dotX}px, ${dotY}px, 0) scale(${pressed ? 0.86 : 1})`;
      if (reticleTransform !== lastReticleTransform) {
        lastReticleTransform = reticleTransform;
        reticle.style.transform = reticleTransform;
      }
      const axisXTransform = `translate3d(0, ${dotY}px, 0)`;
      if (axisXTransform !== lastAxisXTransform) {
        lastAxisXTransform = axisXTransform;
        axisX.style.transform = axisXTransform;
      }
      const axisYTransform = `translate3d(${dotX}px, 0, 0)`;
      if (axisYTransform !== lastAxisYTransform) {
        lastAxisYTransform = axisYTransform;
        axisY.style.transform = axisYTransform;
      }

      const snapped = snapInfo !== null;
      if (snapped !== root.classList.contains('is-snapped')) {
        root.classList.toggle('is-snapped', snapped);
      }
      const magneticSnap = magnetic !== null;
      if (magneticSnap !== root.classList.contains('is-magnetic')) {
        root.classList.toggle('is-magnetic', magneticSnap);
      }

      if (domSnap) {
        // Reuse the rect collected for snap detection; reading a live DOMRect
        // every frame would force a synchronous layout after the HUD updates.
        const r = domSnap.target.rect;
        if (r.width > 0) {
          const sx = r.left - 6;
          const sy = r.top - 6;
          const sw = r.width + 12;
          const sh = r.height + 12;
          const transform = `translate3d(${sx}px, ${sy}px, 0)`;
          if (transform !== lastSnapboxTransform) {
            lastSnapboxTransform = transform;
            snapbox.style.transform = transform;
          }
          const size = `${sw}px|${sh}px`;
          if (size !== lastSnapboxSize) {
            lastSnapboxSize = size;
            snapbox.style.width = `${sw}px`;
            snapbox.style.height = `${sh}px`;
          }
        }
      }

      const locW = locatorWidth || 120;
      const locH = locatorHeight || 26;
      let lx = dotX + 22;
      let ly = dotY + 20;
      if (lx + locW > window.innerWidth - 10) lx = dotX - locW - 22;
      if (ly + locH > window.innerHeight - 10) ly = dotY - locH - 20;

      // Never let the locator cover the Quick Menu popup or leave the viewport.
      const quickMenu = domSnap?.target.el.closest<HTMLElement>('.qm');
      if (quickMenu) {
        const popup = document.getElementById('quick-menu');
        const menuRect = (popup ?? quickMenu).getBoundingClientRect();
        lx = menuRect.left - locW - 12;
        ly = Math.min(Math.max(dotY - 10, 12), window.innerHeight - locH - 12);
        if (lx < 12) {
          lx = Math.min(menuRect.left, window.innerWidth - locW - 12);
          ly = Math.min(menuRect.bottom + 12, window.innerHeight - locH - 12);
        }
      }
      lx = Math.min(Math.max(lx, 12), Math.max(12, window.innerWidth - locW - 12));
      ly = Math.min(Math.max(ly, 12), Math.max(12, window.innerHeight - locH - 12));
      const locatorTransform = `translate3d(${lx}px, ${ly}px, 0)`;
      if (locatorTransform !== lastLocatorTransform) {
        lastLocatorTransform = locatorTransform;
        locator.style.transform = locatorTransform;
      }

      updateHud(now, snapInfo);
      if (active && visible) rafId = requestAnimationFrame(frame);
    }

    function wake() {
      if (!active || rafId || !visible) return;
      lastTime = performance.now();
      rafId = requestAnimationFrame(frame);
    }

    function onPointerMove(event: PointerEvent) {
      if (event.pointerType !== 'mouse') return;
      rawX = event.clientX;
      rawY = event.clientY;
      if (!started) {
        started = true;
        dotX = rawX;
        dotY = rawY;
        for (const point of trail) {
          point.x = rawX;
          point.y = rawY;
        }
      }
      if (!visible) {
        visible = true;
        root.classList.add('is-visible');
        wake();
      }
    }

    function hide() {
      if (!visible && !beaconSnap) return;
      visible = false;
      beaconSnap = null;
      root.classList.remove('is-visible', 'is-snapped', 'is-magnetic');
      currentSnap = null;
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
    }

    function onBeaconSnap(event: Event) {
      const detail = (
        event as CustomEvent<{ x?: number; y?: number; state?: string } | null | undefined>
      ).detail;
      if (detail && typeof detail.x === 'number' && typeof detail.y === 'number') {
        beaconSnap = {
          x: detail.x,
          y: detail.y,
          state: detail.state === 'link' ? 'link' : 'select',
        };
      } else {
        beaconSnap = null;
      }
      rectsDirty = true;
    }

    function onPointerDownCapture(event: PointerEvent) {
      if (event.pointerType !== 'mouse' || event.button !== 0) return;
      if (!currentSnap) return;
      if (currentSnap.el.contains(event.target as Node)) return;
      // Magnetic activation: the visual cursor is snapped onto the target, so
      // a click inside the magnet zone should activate that target too.
      event.preventDefault();
      event.stopPropagation();
      const targetEl = currentSnap.el;
      targetEl.click();
      swallowClickUntil = performance.now() + 480;
    }

    function onClickCapture(event: MouseEvent) {
      if (performance.now() < swallowClickUntil) {
        swallowClickUntil = 0;
        event.preventDefault();
        event.stopPropagation();
      }
    }

    function onPressDown(event: PointerEvent) {
      if (event.pointerType !== 'mouse' || event.button !== 0) return;
      pressed = true;
    }

    function onPressUp(event: PointerEvent) {
      if (event.pointerType !== 'mouse') return;
      pressed = false;
    }

    function markDirty() {
      rectsDirty = true;
      stageRectDirty = true;
    }

    function onResize() {
      markDirty();
      measureLocator();
    }

    const onMediaChange = () => setup();

    // Astro's ClientRouter swaps the root <html> attributes on navigation, which
    // strips the runtime-added cursor class while this persisted island keeps
    // running. Put it back right after every swap and page load.
    const syncRootClass = () => {
      document.documentElement.classList.toggle('has-observatory-cursor', active);
    };
    const onPageSync = () => {
      syncRootClass();
      beaconSnap = null;
      rectsDirty = true;
      lastRectRefresh = 0;
      stageEl = null;
      stageRect = null;
      stageRectDirty = true;
    };

    const mutationObserver = new MutationObserver((records) => {
      // Ignore the cursor's own class/style writes; otherwise every frame marks
      // the target rects dirty and defeats the throttled collectTargets().
      if (records.some((record) => !root.contains(record.target))) rectsDirty = true;
    });

    function setup() {
      const shouldEnable = media.matches;
      if (shouldEnable === active) {
        enabled = active;
        syncRootClass();
        return;
      }
      active = shouldEnable;
      enabled = active;
      syncRootClass();
      if (active) {
        rectsDirty = true;
        targets = collectTargets();
        if (typeof ResizeObserver !== 'undefined') {
          locatorObserver = new ResizeObserver(() => measureLocator());
          locatorObserver.observe(locator);
        }
        measureLocator();
        mutationObserver.observe(document.body, {
          childList: true,
          subtree: true,
          attributes: true,
          attributeFilter: ['class', 'open', 'aria-expanded'],
        });
        document.addEventListener('astro:after-swap', onPageSync);
        document.addEventListener('astro:page-load', onPageSync);
        window.addEventListener('pointermove', onPointerMove, { passive: true });
        window.addEventListener('observatory:beacon-snap', onBeaconSnap);
        window.addEventListener('pointerdown', onPressDown, { passive: true });
        window.addEventListener('pointerup', onPressUp, { passive: true });
        window.addEventListener('pointerdown', onPointerDownCapture, true);
        window.addEventListener('click', onClickCapture, true);
        window.addEventListener('blur', hide);
        window.addEventListener('resize', onResize, { passive: true });
        window.addEventListener('scroll', markDirty, { passive: true });
        document.addEventListener('mouseleave', hide);
        wake();
      } else {
        mutationObserver.disconnect();
        locatorObserver?.disconnect();
        locatorObserver = null;
        document.removeEventListener('astro:after-swap', onPageSync);
        document.removeEventListener('astro:page-load', onPageSync);
        window.removeEventListener('pointermove', onPointerMove);
        window.removeEventListener('observatory:beacon-snap', onBeaconSnap);
        window.removeEventListener('pointerdown', onPressDown);
        window.removeEventListener('pointerup', onPressUp);
        window.removeEventListener('pointerdown', onPointerDownCapture, true);
        window.removeEventListener('click', onClickCapture, true);
        window.removeEventListener('blur', hide);
        window.removeEventListener('resize', onResize);
        window.removeEventListener('scroll', markDirty);
        document.removeEventListener('mouseleave', hide);
        hide();
        if (rafId) {
          cancelAnimationFrame(rafId);
          rafId = 0;
        }
      }
    }

    media.addEventListener('change', onMediaChange);
    setup();
    wake();

    return () => {
      media.removeEventListener('change', onMediaChange);
      if (rafId) cancelAnimationFrame(rafId);
      mutationObserver.disconnect();
      locatorObserver?.disconnect();
      locatorObserver = null;
      document.documentElement.classList.remove('has-observatory-cursor');
      document.removeEventListener('astro:after-swap', onPageSync);
      document.removeEventListener('astro:page-load', onPageSync);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('observatory:beacon-snap', onBeaconSnap);
      window.removeEventListener('pointerdown', onPressDown);
      window.removeEventListener('pointerup', onPressUp);
      window.removeEventListener('pointerdown', onPointerDownCapture, true);
      window.removeEventListener('click', onClickCapture, true);
      window.removeEventListener('blur', hide);
      window.removeEventListener('resize', onResize);
      window.removeEventListener('scroll', markDirty);
      document.removeEventListener('mouseleave', hide);
    };
  });
</script>

<div
  class={['obs-cursor', enabled ? 'is-enabled' : undefined]}
  bind:this={rootEl}
  aria-hidden="true"
>
  <span class="obs-cursor__axis obs-cursor__axis--x" data-cursor-axis-x></span>
  <span class="obs-cursor__axis obs-cursor__axis--y" data-cursor-axis-y></span>

  {#each Array(TRAIL_COUNT) as _, index (index)}
    <i class="obs-cursor__trail" data-cursor-trail></i>
  {/each}

  <span class="obs-cursor__snapbox" data-cursor-snapbox>
    <i class="obs-cursor__corner obs-cursor__corner--tl"></i>
    <i class="obs-cursor__corner obs-cursor__corner--tr"></i>
    <i class="obs-cursor__corner obs-cursor__corner--bl"></i>
    <i class="obs-cursor__corner obs-cursor__corner--br"></i>
  </span>

  <div class="obs-cursor__reticle" data-cursor-reticle>
    <span class="obs-cursor__ring"></span>
    <i class="obs-cursor__tick obs-cursor__tick--n"></i>
    <i class="obs-cursor__tick obs-cursor__tick--e"></i>
    <i class="obs-cursor__tick obs-cursor__tick--s"></i>
    <i class="obs-cursor__tick obs-cursor__tick--w"></i>
    <i class="obs-cursor__dot"></i>

    <span class="obs-cursor__icon obs-cursor__icon--mirror" data-cursor-mirror></span>
    <span class="obs-cursor__icon obs-cursor__icon--arrow">
      <svg
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        stroke-width="1.7"
        stroke-linecap="round"
        stroke-linejoin="round"
      >
        <path d="M4.2 11.8 11.8 4.2M5.8 4.2h6v6" />
      </svg>
    </span>
    <span class="obs-cursor__icon obs-cursor__icon--link">
      <svg
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        stroke-width="1.6"
        stroke-linecap="round"
        stroke-linejoin="round"
      >
        <path
          d="M6.6 9.4l2.8-2.8M7.4 4.8l1-1a2.4 2.4 0 0 1 3.4 3.4l-1 1M8.6 11.2l-1 1a2.4 2.4 0 0 1-3.4-3.4l1-1"
        />
      </svg>
    </span>
    <span class="obs-cursor__icon obs-cursor__icon--signal">
      <svg
        viewBox="0 0 18 16"
        fill="none"
        stroke="currentColor"
        stroke-width="1.5"
        stroke-linecap="round"
        stroke-linejoin="round"
      >
        <path d="M1.5 8.5h2.2l1.3-3.4 2 7 2-9.2 1.8 7 1.3-2.4h4.4" />
      </svg>
    </span>
    <span class="obs-cursor__icon obs-cursor__icon--section">
      <svg
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        stroke-width="1.5"
        stroke-linecap="round"
      >
        <circle cx="8" cy="8" r="4.2" />
        <path d="M8 1.5v2.2M8 12.3v2.2M1.5 8h2.2M12.3 8h2.2" />
      </svg>
    </span>
    <span class="obs-cursor__icon obs-cursor__icon--enter">
      <svg
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        stroke-width="1.6"
        stroke-linecap="round"
        stroke-linejoin="round"
      >
        <path d="M2.5 8h10M8.5 4l4 4-4 4" />
      </svg>
    </span>
    <span class="obs-cursor__icon obs-cursor__icon--menu">
      <svg
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        stroke-width="1.7"
        stroke-linecap="round"
      >
        <path d="M3 5.2h10M3 8h10M3 10.8h10" />
      </svg>
    </span>
    <span class="obs-cursor__icon obs-cursor__icon--toggle">
      <svg
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        stroke-width="1.6"
        stroke-linecap="round"
        stroke-linejoin="round"
      >
        <path d="M3 5.5h9M9.4 2.8 12.2 5.5 9.4 8.2M13 10.5H4M6.6 7.8 3.8 10.5l2.8 2.7" />
      </svg>
    </span>
    <span class="obs-cursor__icon obs-cursor__icon--select">
      <svg
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        stroke-width="1.6"
        stroke-linecap="round"
        stroke-linejoin="round"
      >
        <path d="M4 2.8 11.8 8 8.2 8.8 6.6 12.2 4 2.8Z" />
      </svg>
    </span>
  </div>

  <div class="obs-cursor__hud num" data-cursor-hud>
    <span data-cursor-coords>X 0000 · Y 0000</span>
    <span class="obs-cursor__hud-sep">/</span>
    <span data-cursor-polar>R 0.00 · AZ 000°</span>
  </div>

  <div class="obs-cursor__locator" data-glass="surface" data-cursor-locator>
    <span class="obs-cursor__locator-mode" data-cursor-mode>{t('cursor.locator')}</span>
  </div>
</div>

<style>
  :global(html.has-observatory-cursor),
  :global(html.has-observatory-cursor *) {
    cursor: none !important;
  }

  .obs-cursor {
    position: fixed;
    inset: 0;
    z-index: 90;
    display: none;
    overflow: hidden;
    pointer-events: none;
    color: var(--color-ink);
    font-family: var(--font-ui);
    contain: strict;
  }

  .obs-cursor.is-enabled {
    display: block;
  }

  .obs-cursor__axis {
    position: absolute;
    top: 0;
    left: 0;
    opacity: 0;
    color: var(--color-ink);
    transition: opacity 260ms var(--ease-out-quart);
    will-change: transform;
  }

  .obs-cursor.is-visible .obs-cursor__axis {
    opacity: 0.16;
  }

  .obs-cursor.is-snapped .obs-cursor__axis {
    opacity: 0.05;
  }

  .obs-cursor__axis--x {
    width: 100vw;
    height: 1px;
    background-image: linear-gradient(90deg, currentColor 48%, transparent 0);
    background-size: 9px 1px;
  }

  .obs-cursor__axis--y {
    width: 1px;
    height: 100vh;
    background-image: linear-gradient(180deg, currentColor 48%, transparent 0);
    background-size: 1px 9px;
  }

  .obs-cursor__trail {
    position: absolute;
    top: 0;
    left: 0;
    width: 4px;
    height: 4px;
    border-radius: var(--radius-pill);
    background-color: var(--color-klein-500);
    opacity: 0;
    transition: opacity 220ms var(--ease-out-quart);
    will-change: transform;
  }

  .obs-cursor.is-visible:not(.is-snapped) .obs-cursor__trail {
    opacity: 0.28;
  }

  .obs-cursor.is-visible:not(.is-snapped) .obs-cursor__trail:nth-of-type(2) {
    opacity: 0.22;
  }

  .obs-cursor.is-visible:not(.is-snapped) .obs-cursor__trail:nth-of-type(3) {
    opacity: 0.18;
  }

  .obs-cursor.is-visible:not(.is-snapped) .obs-cursor__trail:nth-of-type(4) {
    opacity: 0.14;
  }

  .obs-cursor.is-visible:not(.is-snapped) .obs-cursor__trail:nth-of-type(5) {
    opacity: 0.1;
  }

  .obs-cursor.is-visible:not(.is-snapped) .obs-cursor__trail:nth-of-type(6) {
    opacity: 0.06;
  }

  .obs-cursor__snapbox {
    position: absolute;
    top: 0;
    left: 0;
    width: 0;
    height: 0;
    border: 1px solid color-mix(in oklab, var(--color-klein-500) 34%, transparent);
    border-radius: 15px;
    background-color: color-mix(in oklab, var(--color-klein-400) 5%, transparent);
    opacity: 0;
    transition:
      opacity 180ms var(--ease-out-quart),
      width 240ms var(--ease-out-quart),
      height 240ms var(--ease-out-quart),
      border-radius 240ms var(--ease-out-quart);
    will-change: transform, width, height;
  }

  .obs-cursor.is-visible.is-snapped .obs-cursor__snapbox {
    opacity: 1;
  }

  /* Magnetic beacon snap uses the reticle itself — no rectangular snap box. */
  .obs-cursor.is-visible.is-snapped.is-magnetic .obs-cursor__snapbox {
    opacity: 0;
  }

  .obs-cursor__corner {
    position: absolute;
    width: 9px;
    height: 9px;
    border: 0 solid var(--color-klein-500);
  }

  .obs-cursor__corner--tl {
    top: -1px;
    left: -1px;
    border-top-width: 2px;
    border-left-width: 2px;
    border-top-left-radius: 6px;
  }

  .obs-cursor__corner--tr {
    top: -1px;
    right: -1px;
    border-top-width: 2px;
    border-right-width: 2px;
    border-top-right-radius: 6px;
  }

  .obs-cursor__corner--bl {
    bottom: -1px;
    left: -1px;
    border-bottom-width: 2px;
    border-left-width: 2px;
    border-bottom-left-radius: 6px;
  }

  .obs-cursor__corner--br {
    right: -1px;
    bottom: -1px;
    border-right-width: 2px;
    border-bottom-width: 2px;
    border-bottom-right-radius: 6px;
  }

  .obs-cursor__reticle {
    position: absolute;
    top: 0;
    left: 0;
    width: 40px;
    height: 40px;
    margin: -20px 0 0 -20px;
    opacity: 0;
    transition: opacity 180ms var(--ease-out-quart);
    will-change: transform;
  }

  .obs-cursor.is-visible .obs-cursor__reticle {
    opacity: 1;
  }

  .obs-cursor__ring {
    position: absolute;
    inset: 8px;
    border: 1px solid color-mix(in oklab, var(--color-ink) 58%, transparent);
    border-radius: var(--radius-pill);
    background-color: color-mix(in oklab, var(--color-paper) 16%, transparent);
    transition:
      inset 240ms var(--ease-out-expo),
      background-color 240ms var(--ease-out-quart),
      border-color 240ms var(--ease-out-quart),
      transform 240ms var(--ease-out-expo);
  }

  .obs-cursor__tick {
    position: absolute;
    background-color: color-mix(in oklab, var(--color-ink) 70%, transparent);
    transition:
      opacity 160ms var(--ease-out-quart),
      transform 240ms var(--ease-out-expo);
  }

  .obs-cursor__tick--n,
  .obs-cursor__tick--s {
    left: 50%;
    width: 1px;
    height: 5px;
    margin-left: -0.5px;
  }

  .obs-cursor__tick--n {
    top: 0;
  }

  .obs-cursor__tick--s {
    bottom: 0;
  }

  .obs-cursor__tick--e,
  .obs-cursor__tick--w {
    top: 50%;
    width: 5px;
    height: 1px;
    margin-top: -0.5px;
  }

  .obs-cursor__tick--e {
    right: 0;
  }

  .obs-cursor__tick--w {
    left: 0;
  }

  .obs-cursor__dot {
    position: absolute;
    top: 50%;
    left: 50%;
    width: 4px;
    height: 4px;
    margin: -2px 0 0 -2px;
    border-radius: var(--radius-pill);
    background-color: var(--color-klein-500);
    box-shadow: 0 0 0 3px color-mix(in oklab, var(--color-klein-400) 24%, transparent);
    transition:
      transform 200ms var(--ease-out-expo),
      opacity 160ms var(--ease-out-quart);
  }

  .obs-cursor__icon {
    position: absolute;
    inset: 0;
    display: grid;
    place-items: center;
    color: var(--color-on-ink);
    opacity: 0;
    transform: scale(0.55) rotate(-18deg);
    transition:
      opacity 160ms var(--ease-out-quart),
      transform 260ms var(--ease-out-expo);
  }

  .obs-cursor__icon svg {
    width: 15px;
    height: 15px;
  }

  .obs-cursor.is-snapped .obs-cursor__ring {
    inset: 2px;
    border-color: var(--color-klein-500);
    background-color: var(--color-ink);
    box-shadow: 0 0 0 4px color-mix(in oklab, var(--color-klein-400) 18%, transparent);
  }

  .obs-cursor.is-snapped .obs-cursor__tick {
    opacity: 0;
  }

  .obs-cursor.is-snapped .obs-cursor__dot {
    opacity: 0;
    transform: scale(0.2);
  }

  :global(.obs-cursor[data-state='default']) .obs-cursor__icon {
    opacity: 0;
  }

  :global(.obs-cursor.is-snapped[data-state='arrow']) .obs-cursor__icon--arrow,
  :global(.obs-cursor.is-snapped[data-state='link']) .obs-cursor__icon--link,
  :global(.obs-cursor.is-snapped[data-state='signal']) .obs-cursor__icon--signal,
  :global(.obs-cursor.is-snapped[data-state='section']) .obs-cursor__icon--section,
  :global(.obs-cursor.is-snapped[data-state='enter']) .obs-cursor__icon--enter,
  :global(.obs-cursor.is-snapped[data-state='menu']) .obs-cursor__icon--menu,
  :global(.obs-cursor.is-snapped[data-state='toggle']) .obs-cursor__icon--toggle,
  :global(.obs-cursor.is-snapped[data-state='select']) .obs-cursor__icon--select {
    opacity: 1;
    transform: scale(1) rotate(0deg);
  }

  :global(.obs-cursor.is-snapped.is-mirrored) .obs-cursor__icon:not(.obs-cursor__icon--mirror) {
    opacity: 0;
    transform: scale(0.55) rotate(-18deg);
  }

  :global(.obs-cursor.is-snapped.is-mirrored) .obs-cursor__icon--mirror {
    opacity: 1;
    transform: scale(1) rotate(0deg);
  }

  :global(.obs-cursor[data-state='signal']) .obs-cursor__ring,
  :global(.obs-cursor[data-state='enter']) .obs-cursor__ring {
    background-color: var(--color-klein-600);
    border-color: var(--color-klein-400);
    box-shadow: 0 0 0 5px color-mix(in oklab, var(--color-klein-400) 24%, transparent);
  }

  /* Top-right coordinate readout — always on while the cursor is active. */
  .obs-cursor__hud {
    position: absolute;
    top: 14px;
    right: 18px;
    display: flex;
    gap: 5px;
    color: var(--color-muted);
    font-family: var(--font-ui);
    font-size: var(--fs-micro);
    line-height: 1.4;
    letter-spacing: 0.04em;
    white-space: nowrap;
    opacity: 0;
    transition: opacity 220ms var(--ease-out-quart);
  }

  .obs-cursor.is-visible .obs-cursor__hud {
    opacity: 1;
  }

  .obs-cursor__hud-sep {
    color: var(--color-line-strong);
  }

  /* ≤1199 the SignalNav collapses into a fixed top-right toggle — drop below it. */
  @media (max-width: 1199px) {
    .obs-cursor__hud {
      top: 68px;
    }
  }

  /* Interaction label — only visible while snapped to a target. */
  .obs-cursor__locator {
    position: absolute;
    top: 0;
    left: 0;
    display: inline-flex;
    align-items: center;
    padding: 5px 10px;
    border-radius: var(--radius-sm);
    /* material: [data-glass='surface'] in styles/glass.css */
    opacity: 0;
    transition:
      opacity 160ms var(--ease-out-quart),
      background-color 200ms var(--ease-out-quart);
    will-change: transform;
  }

  .obs-cursor.is-visible.is-snapped .obs-cursor__locator {
    opacity: 1;
  }

  .obs-cursor.is-snapped .obs-cursor__locator {
    background-color: color-mix(in oklab, var(--color-klein-500) 10%, var(--color-glass-surface));
  }

  .obs-cursor__locator-mode {
    overflow: hidden;
    max-width: 210px;
    color: var(--color-ink);
    font-size: var(--fs-micro);
    font-weight: 700;
    line-height: 1.3;
    letter-spacing: 0.04em;
    white-space: nowrap;
    text-overflow: ellipsis;
  }

  .obs-cursor.is-snapped .obs-cursor__locator-mode {
    color: var(--color-klein-600);
  }

  @media (prefers-reduced-motion: reduce) {
    .obs-cursor__ring,
    .obs-cursor__icon,
    .obs-cursor__snapbox,
    .obs-cursor__locator {
      transition-duration: 100ms;
    }

    .obs-cursor.is-visible:not(.is-snapped) .obs-cursor__trail {
      opacity: 0;
    }
  }
</style>
