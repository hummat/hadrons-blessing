<script lang="ts">
  import { asset } from "$app/paths";
  import { staticAsset } from "#lib/static-asset.ts";
  import { isTalentTreeNodeSelected } from "#lib/talent-tree.ts";

  // Draws a talent tree the way the game's talent view does (scripts/ui/views/talent_builder_view):
  // each node is a box of its type's size with its top-left corner at the layout's x, y; the icon,
  // the type's frame and, once chosen, the type's selected frame are stacked in that box; lines run
  // between node centres plus `connector_offset`. Sizes, frames, colours and the type titles come
  // from the tree DAG's `view` (`npm run trees:build`), the frame images from Games Lantern
  // (`npm run icons:build`).

  // Portal action — moves the node to document.body so position: fixed escapes
  // any transformed/animated ancestor (e.g. `.hb-reveal`).
  function portal(node: HTMLElement) {
    if (typeof document === "undefined") return { destroy() {} };
    document.body.appendChild(node);
    return { destroy() { node.remove(); } };
  }

  type TreeNode = {
    widget_name: string;
    entity_id: string | null;
    selection_ids: string[];
    talent_internal_name: string | null;
    type: string;
    x: number;
    y: number;
    connector_offset: [number, number];
    icon_key: string | null;
    children: string[];
  };

  type LocText = { loc_key: string; text: string | null };

  type TreeView = {
    title: LocText;
    line_chosen: { fill_color: string; blur_color: string };
    node_types: Record<string, {
      size: [number, number];
      frame: string | null;
      selected_frame: string | null;
      display_name: LocText | null;
    }>;
  };

  type TreeDag = { view: TreeView; nodes: TreeNode[] };

  type IconAsset = { entity_id: string; image_path: string };
  type LabelMap = Record<string, { display_name: string }>;
  type FrameAssets = { frames: Record<string, string>; start: Record<string, string> };

  type Props = {
    classDomain: string; // "veteran" | "zealot" | ...
    selectedEntityIds: ReadonlySet<string>;
    treeId?: string;
    /** Show the game's view title above the tree; off where a page heading already names it. */
    showTitle?: boolean;
  };
  let { classDomain, selectedEntityIds, treeId = undefined, showTitle = true }: Props = $props();
  let resolvedTreeId = $derived(treeId ?? classDomain);

  // Room around the outermost node boxes for the chosen-frame glow.
  const PADDING = 40;

  let dag = $state<TreeDag | null>(null);
  let iconByEntityId = $state<Record<string, string>>({});
  let labels = $state<LabelMap>({});
  let frameAssets = $state<FrameAssets>({ frames: {}, start: {} });
  let loadError = $state<string | null>(null);
  let loadToken = 0;

  // Hover — cursor-anchored tooltip, no pan/zoom.
  let hoverWidget = $state<string | null>(null);
  let hoverScreen = $state<{ x: number; y: number } | null>(null);

  // ------------------------------------------------------------------ loaders

  async function loadAll(requestedTreeId: string) {
    const token = ++loadToken;
    dag = null;
    loadError = null;

    try {
      const [treeRes, labelsRes, iconsRes, framesRes] = await Promise.all([
        fetch(staticAsset(`data/trees/${requestedTreeId}.json`)),
        fetch(asset("data/talent-labels.json")),
        fetch(asset("data/icon-assets.json")),
        fetch(asset("data/talent-frame-assets.json")),
      ]);
      if (!treeRes.ok) throw new Error(`tree fetch: HTTP ${treeRes.status}`);
      const nextDag = await treeRes.json() as TreeDag;
      const nextLabels = labelsRes.ok ? await labelsRes.json() as LabelMap : {};
      const nextIcons: Record<string, string> = {};
      if (iconsRes.ok) {
        for (const [entityId, record] of Object.entries(await iconsRes.json() as Record<string, IconAsset>)) {
          nextIcons[entityId] = record.image_path;
        }
      }
      const nextFrames = framesRes.ok ? await framesRes.json() as FrameAssets : { frames: {}, start: {} };
      if (token !== loadToken) return;
      dag = nextDag;
      labels = nextLabels;
      iconByEntityId = nextIcons;
      frameAssets = nextFrames;
    } catch (error) {
      if (token !== loadToken) return;
      loadError = error instanceof Error ? error.message : String(error);
    }
  }

  $effect(() => {
    void loadAll(resolvedTreeId);
  });

  // ------------------------------------------------------------------ derived

  let nodeByWidget = $derived.by(() => {
    const map = new Map<string, TreeNode>();
    for (const node of dag?.nodes ?? []) map.set(node.widget_name, node);
    return map;
  });

  // Deduplicated edge list; two-way links draw once.
  let edges = $derived.by(() => {
    const out: Array<{ from: TreeNode; to: TreeNode; key: string }> = [];
    const seen = new Set<string>();
    for (const node of dag?.nodes ?? []) {
      for (const childWidget of node.children) {
        const child = nodeByWidget.get(childWidget);
        if (!child) continue;
        const key = `${node.widget_name}→${childWidget}`;
        if (seen.has(key) || seen.has(`${childWidget}→${node.widget_name}`)) continue;
        seen.add(key);
        out.push({ from: node, to: child, key });
      }
    }
    return out;
  });

  // Visible area: the node boxes plus padding, the way Games Lantern crops the tree.
  let bounds = $derived.by(() => {
    if (!dag) return null;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const node of dag.nodes) {
      const [width, height] = sizeOf(node);
      minX = Math.min(minX, node.x);
      minY = Math.min(minY, node.y);
      maxX = Math.max(maxX, node.x + width);
      maxY = Math.max(maxY, node.y + height);
    }
    return { x: minX - PADDING, y: minY - PADDING, width: maxX - minX + 2 * PADDING, height: maxY - minY + 2 * PADDING };
  });

  let filterId = $derived(`hb-tree-chosen-${resolvedTreeId}`);

  function sizeOf(node: TreeNode): [number, number] {
    return dag!.view.node_types[node.type].size;
  }

  function connectorPoint(node: TreeNode): { x: number; y: number } {
    const [width, height] = sizeOf(node);
    return { x: node.x + width / 2 + node.connector_offset[0], y: node.y + height / 2 + node.connector_offset[1] };
  }

  function isSelected(node: TreeNode): boolean {
    return isTalentTreeNodeSelected(node, selectedEntityIds);
  }

  // The game lights a line once its child is chosen and its parent is chosen or is the start node
  // (talent_builder_view.lua `_draw_connection_between_widgets`).
  function isTaken(node: TreeNode): boolean {
    return node.type === "start" || isSelected(node);
  }

  function frameImage(name: string | null): string | null {
    return name && frameAssets.frames[name] ? staticAsset(frameAssets.frames[name]) : null;
  }

  function iconFor(node: TreeNode): string | null {
    return node.entity_id && iconByEntityId[node.entity_id] ? staticAsset(iconByEntityId[node.entity_id]) : null;
  }

  // Class start nodes show the class emblem. The stimm tree's start node is a frame around a
  // stimm globe (broker_stimm_builder_view.lua `_create_node_widget`) that Games Lantern does not
  // host, so it gets a plain round frame around a dark disc.
  function startEmblem(node: TreeNode): string | null {
    const emblem = node.icon_key ? frameAssets.start[node.icon_key] : undefined;
    return emblem ? staticAsset(emblem) : null;
  }

  function labelFor(node: TreeNode): string {
    if (node.entity_id && labels[node.entity_id]?.display_name) {
      return labels[node.entity_id].display_name;
    }
    if (node.type === "stat" && node.talent_internal_name) {
      return formatStatNodeName(node.talent_internal_name);
    }
    return node.talent_internal_name ?? node.widget_name.slice(0, 10);
  }

  // Parse stat-node internal names like `base_toughness_boost_node_buff_low_1`
  // into "Toughness Boost (low +1)". GL doesn't label stat nodes, so without
  // this the tooltip shows raw snake_case, which is useless.
  const STAT_TIER_PATTERNS = [
    /_node_buff_low_(\d+)$/,
    /_node_buff_medium_(\d+)$/,
    /_node_buff_high_(\d+)$/,
    /_node_buff_(\d+)$/,
    /_node_low_(\d+)$/,
    /_node_medium_(\d+)$/,
    /_node_high_(\d+)$/,
    /_node_(\d+)$/,
  ];
  function formatStatNodeName(internal: string): string {
    let family = internal;
    let tier: string | null = null;
    let variant: string | null = null;
    for (const pattern of STAT_TIER_PATTERNS) {
      const match = internal.match(pattern);
      if (match) {
        family = internal.slice(0, match.index);
        variant = match[1];
        // Derive tier label from the matched tier word.
        const tierWord = pattern.source.match(/(low|medium|high)/);
        if (tierWord) tier = tierWord[1];
        break;
      }
    }
    const display = family
      .replace(/^base_/, "")
      .split("_")
      .filter(Boolean)
      .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
      .join(" ");
    if (tier && variant) return `${display} (${tier} ${variant})`;
    if (tier) return `${display} (${tier})`;
    if (variant) return `${display} (${variant})`;
    return display;
  }

  // ------------------------------------------------------------------ hover

  function onNodeEnter(e: MouseEvent, widget: string) {
    hoverWidget = widget;
    hoverScreen = { x: e.clientX, y: e.clientY };
  }

  function onNodeMove(e: MouseEvent) {
    if (hoverWidget) hoverScreen = { x: e.clientX, y: e.clientY };
  }

  function onNodeLeave() {
    hoverWidget = null;
    hoverScreen = null;
  }

  let hoveredNode = $derived(hoverWidget ? nodeByWidget.get(hoverWidget) ?? null : null);
</script>

<section class="hb-tree-shell" aria-label="Talent tree">
  {#if showTitle && dag?.view.title.text}
    <header class="hb-tree-head">
      <span class="hb-tree-title">{dag.view.title.text}</span>
    </header>
  {/if}

  <div
    class="hb-tree-viewport"
    style={bounds ? `aspect-ratio: ${bounds.width} / ${bounds.height};` : undefined}
    aria-label="Talent tree viewport"
  >
    {#if loadError}
      <p class="hb-tree-error">Could not load talent tree: {loadError}</p>
    {:else if !dag || !bounds}
      <p class="hb-tree-loading">Loading…</p>
    {:else}
      <svg
        class="hb-tree-svg"
        viewBox={`${bounds.x} ${bounds.y} ${bounds.width} ${bounds.height}`}
        preserveAspectRatio="xMidYMid meet"
        xmlns="http://www.w3.org/2000/svg"
      >
        <defs>
          <!-- Paints a white shape in the class's chosen-line colour with a glow, as the game tints
               chosen lines and selected frames (archetype_glow_colors.line_chosen). -->
          <filter id={filterId} x="-30%" y="-30%" width="160%" height="160%" color-interpolation-filters="sRGB">
            <feFlood flood-color={dag.view.line_chosen.blur_color} />
            <feComposite in2="SourceAlpha" operator="in" />
            <feGaussianBlur stdDeviation="5" result="glow" />
            <feFlood flood-color={dag.view.line_chosen.fill_color} />
            <feComposite in2="SourceAlpha" operator="in" result="fill" />
            <feMerge>
              <feMergeNode in="glow" />
              <feMergeNode in="fill" />
            </feMerge>
          </filter>
        </defs>

        <g class="hb-tree-edges">
          {#each edges as edge (edge.key)}
            {@const a = connectorPoint(edge.from)}
            {@const b = connectorPoint(edge.to)}
            <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} class="hb-tree-edge-base" />
            {#if !(isTaken(edge.from) && isTaken(edge.to))}
              <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} class="hb-tree-edge-core" />
            {/if}
          {/each}
          <g filter={`url(#${filterId})`}>
            {#each edges.filter((edge) => isTaken(edge.from) && isTaken(edge.to)) as edge (edge.key)}
              {@const a = connectorPoint(edge.from)}
              {@const b = connectorPoint(edge.to)}
              <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} class="hb-tree-edge-chosen" />
            {/each}
          </g>
        </g>

        <g class="hb-tree-nodes">
          {#each dag.nodes as node (node.widget_name)}
            {@const [width, height] = sizeOf(node)}
            {@const typeView = dag.view.node_types[node.type]}
            {#if node.type === "start"}
              {@const emblem = startEmblem(node)}
              {@const fallbackFrame = emblem ? null : frameImage("circular_frame")}
              {#if emblem}
                <image href={emblem} x={node.x} y={node.y} {width} {height} />
              {:else if fallbackFrame}
                <circle cx={node.x + width / 2} cy={node.y + height / 2} r={width * 0.3} class="hb-tree-start-globe" />
                <image href={fallbackFrame} x={node.x} y={node.y} {width} {height} />
              {/if}
            {:else}
              {@const selected = isSelected(node)}
              {@const icon = iconFor(node)}
              {@const frame = frameImage(typeView.frame)}
              {@const selectedFrame = selected ? frameImage(typeView.selected_frame) : null}
              <g
                transform={`translate(${node.x}, ${node.y})`}
                class="hb-tree-node"
                class:hb-tree-node--dim={!selected}
                role="button"
                tabindex="0"
                aria-label={labelFor(node)}
                onmouseenter={(e) => onNodeEnter(e, node.widget_name)}
                onmousemove={onNodeMove}
                onmouseleave={onNodeLeave}
                onfocus={(e) => {
                  const bbox = (e.currentTarget as SVGGElement).getBoundingClientRect();
                  onNodeEnter(
                    { clientX: bbox.left + bbox.width / 2, clientY: bbox.top } as MouseEvent,
                    node.widget_name,
                  );
                }}
                onblur={onNodeLeave}
              >
                {#if icon}
                  <image class="hb-tree-node-icon" href={icon} {width} {height} />
                {/if}
                {#if frame}
                  <image class="hb-tree-node-frame" href={frame} {width} {height} />
                {/if}
                {#if selectedFrame}
                  <image href={selectedFrame} {width} {height} filter={`url(#${filterId})`} />
                {/if}
              </g>
            {/if}
          {/each}
        </g>
      </svg>
    {/if}

    {#if hoveredNode && hoverScreen}
      {@const typeName = dag?.view.node_types[hoveredNode.type]?.display_name?.text}
      <div
        use:portal
        class="hb-tree-tip"
        style={`left: ${hoverScreen.x + 16}px; top: ${hoverScreen.y + 16}px;`}
        role="status"
      >
        {#if typeName}
          <div class="hb-tree-tip-sub">{typeName}</div>
        {/if}
        <div class="hb-tree-tip-title">{labelFor(hoveredNode)}</div>
      </div>
    {/if}
  </div>
</section>

<style>
  .hb-tree-shell {
    background: linear-gradient(180deg, rgba(255,255,255,0.01), rgba(0,0,0,0.12));
    border: 1px solid var(--hb-line);
    border-radius: 2px;
    overflow: hidden;
    display: flex; flex-direction: column;
  }

  .hb-tree-head {
    padding: 10px 14px;
    background: linear-gradient(180deg, rgba(255,255,255,0.02), transparent);
    border-bottom: 1px solid var(--hb-line);
  }
  .hb-tree-title {
    font-family: "Cormorant Garamond", serif;
    font-style: italic;
    font-size: 16px;
    color: var(--hb-ink);
  }

  .hb-tree-viewport {
    position: relative;
    width: 100%;
    /* aspect-ratio is set inline from the node bounds; fallback keeps the box alive
       while loading */
    aspect-ratio: 16 / 9;
    background:
      radial-gradient(ellipse at center, rgba(255,170,80,0.03), transparent 70%),
      #050608;
  }
  .hb-tree-svg {
    display: block;
    width: 100%;
    height: 100%;
  }

  .hb-tree-loading,
  .hb-tree-error {
    position: absolute; inset: 0;
    display: grid; place-items: center;
    font-family: "Oswald", sans-serif;
    letter-spacing: 0.26em;
    text-transform: uppercase;
    color: var(--hb-ink-faint);
    font-size: 12px;
  }
  .hb-tree-error { color: var(--hb-blood); text-transform: none; letter-spacing: 0; }

  /* Lines: the game's path textures are not mirrored, so these approximate them the way Games
     Lantern does, a dark rail with a dark core that turns into the class colour once chosen. */
  .hb-tree-edge-base { stroke: #31302e; stroke-width: 8; }
  .hb-tree-edge-core { stroke: #0f0e0c; stroke-width: 4; }
  .hb-tree-edge-chosen { stroke: #fff; stroke-width: 4; }
  .hb-tree-start-globe { fill: #0b0c0e; }

  /* Nodes: an untaken node's icon is dark, as in the game. */
  .hb-tree-node--dim .hb-tree-node-icon { filter: brightness(0.35); }
  .hb-tree-node { cursor: pointer; }
  .hb-tree-node:focus { outline: none; }
  .hb-tree-node:focus-visible .hb-tree-node-frame { filter: brightness(1.6); }

  /* Tooltip */
  .hb-tree-tip {
    position: fixed;
    z-index: 9998;
    min-width: 220px;
    max-width: 300px;
    padding: 10px 12px;
    background: linear-gradient(180deg, rgba(20,14,8,0.96), rgba(8,10,14,0.96));
    border: 1px solid var(--hb-amber-deep);
    border-radius: 2px;
    box-shadow: 0 12px 30px rgba(0,0,0,0.6);
    pointer-events: none;
    color: var(--hb-ink);
  }
  .hb-tree-tip-sub {
    font-family: "Oswald", sans-serif;
    font-size: 9px;
    letter-spacing: 0.26em;
    text-transform: uppercase;
    color: var(--hb-amber);
    margin-bottom: 4px;
  }
  .hb-tree-tip-title {
    font-family: "Cormorant Garamond", serif;
    font-style: italic;
    font-size: 15px;
    line-height: 1.25;
    color: var(--hb-ink);
  }
</style>
