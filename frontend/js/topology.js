/**
 * Network Topology Visualizer (SVG)
 * Cybernetic Command Center & Algorithm Visualization Lab
 * Renders interactive nodes (Regions, Edge Servers, Origin) with real-time dynamic flow paths,
 * animated traffic particles, capacity utilization gauges, and latency telemetry.
 */

export const TopologyViewer = {
  containerId: 'topology-svg',
  onNodeClick: null,

  // Node Layout Coordinates in 960x480 coordinate space
  nodes: {
    // Left: 5 Client Regions
    'reg-pune':      { x: 130, y: 70,  type: 'region', label: 'Pune',      sub: 'Demand: 2,500 req/s', id: 0, name: 'Pune', demand: 2500 },
    'reg-mumbai':    { x: 130, y: 155, type: 'region', label: 'Mumbai',    sub: 'Demand: 3,500 req/s', id: 1, name: 'Mumbai', demand: 3500 },
    'reg-delhi':     { x: 130, y: 240, type: 'region', label: 'Delhi',     sub: 'Demand: 2,000 req/s', id: 2, name: 'Delhi', demand: 2000 },
    'reg-bangalore': { x: 130, y: 325, type: 'region', label: 'Bangalore', sub: 'Demand: 2,500 req/s', id: 3, name: 'Bangalore', demand: 2500 },
    'reg-hyderabad': { x: 130, y: 410, type: 'region', label: 'Hyderabad', sub: 'Demand: 1,500 req/s', id: 4, name: 'Hyderabad', demand: 1500 },

    // Middle-Right: 4 Edge Servers
    'srv-pune':      { x: 530, y: 85,  type: 'server', label: 'Pune Server',      sub: 'Cap: 5,000 req/s', id: 0, name: 'Pune Server', healthy: true, capacity: 5000, allocated: 0 },
    'srv-mumbai':    { x: 530, y: 185, type: 'server', label: 'Mumbai Server',    sub: 'Cap: 6,000 req/s', id: 1, name: 'Mumbai Server', healthy: true, capacity: 6000, allocated: 0 },
    'srv-delhi':     { x: 530, y: 285, type: 'server', label: 'Delhi Server',     sub: 'Cap: 4,500 req/s', id: 2, name: 'Delhi Server', healthy: true, capacity: 4500, allocated: 0 },
    'srv-bangalore': { x: 530, y: 385, type: 'server', label: 'Bangalore Server', sub: 'Cap: 5,000 req/s', id: 3, name: 'Bangalore Server', healthy: true, capacity: 5000, allocated: 0 },

    // Far-Right: Origin Central DC
    'origin':        { x: 830, y: 235, type: 'origin', label: 'Origin Server',    sub: 'Capacity: Unlimited', id: -1, name: 'Origin Server', allocated: 0 }
  },

  init(onNodeSelect) {
    this.onNodeClick = onNodeSelect;
    this.render();
  },

  render(networkData = null, routingAllocations = null) {
    const targets = [
      document.getElementById('topology-svg'),
      document.getElementById('hero-topology-svg'),
      document.getElementById('infrastructure-topology-svg')
    ].filter(Boolean);

    if (targets.length === 0) return;

    // Reset allocated flow counters for server utilization gauges
    Object.values(this.nodes).forEach(n => {
      if (n.type === 'server' || n.type === 'origin') {
        n.allocated = 0;
      }
    });

    // Apply live network status if provided
    if (networkData && networkData.servers) {
      networkData.servers.forEach(srv => {
        const key = this.getServerKey(srv.name);
        if (key && this.nodes[key]) {
          const isHealthy = srv.isActive ?? srv.isHealthy ?? srv.healthy ?? true;
          const cap = srv.configuredCapacity ?? srv.capacity ?? 5000;
          const avail = srv.availableCapacity ?? (isHealthy ? cap : 0);
          this.nodes[key].healthy = isHealthy;
          this.nodes[key].capacity = cap;
          this.nodes[key].sub = isHealthy ? `Capacity: ${cap.toLocaleString()} req/s` : 'OFFLINE (Outage)';
        }
      });
    }

    if (networkData && networkData.regions) {
      networkData.regions.forEach(reg => {
        const key = this.getRegionKey(reg.name);
        if (key && this.nodes[key]) {
          const dem = reg.trafficDemand || 0;
          this.nodes[key].demand = dem;
          this.nodes[key].sub = `Demand: ${dem.toLocaleString()} req/s`;
        }
      });
    }

    // Tally allocated flows
    if (routingAllocations && routingAllocations.length > 0) {
      routingAllocations.forEach(a => {
        const to = a.to || a.to_node || a.server_name || '';
        const flow = a.flow ?? a.allocated_traffic ?? 0;
        const key = this.getServerKey(to);
        if (key && this.nodes[key]) {
          this.nodes[key].allocated = (this.nodes[key].allocated || 0) + flow;
        }
      });
    }

    // Build SVG Elements
    const defsHtml = `
      <defs>
        <linearGradient id="cyber-grad-cyan" x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stop-color="#00D9FF" stop-opacity="0.8"/>
          <stop offset="100%" stop-color="#397BFF" stop-opacity="0.2"/>
        </linearGradient>
        <linearGradient id="cyber-grad-emerald" x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stop-color="#00F5A0" stop-opacity="0.8"/>
          <stop offset="100%" stop-color="#059669" stop-opacity="0.2"/>
        </linearGradient>
        <linearGradient id="cyber-grad-rose" x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stop-color="#FF4568" stop-opacity="0.9"/>
          <stop offset="100%" stop-color="#991B1B" stop-opacity="0.2"/>
        </linearGradient>
        <filter id="glow-cyan" x="-30%" y="-30%" width="160%" height="160%">
          <feGaussianBlur stdDeviation="3.5" result="blur" />
          <feMerge>
            <feMergeNode in="blur"/>
            <feMergeNode in="SourceGraphic"/>
          </feMerge>
        </filter>
        <filter id="glow-emerald" x="-30%" y="-30%" width="160%" height="160%">
          <feGaussianBlur stdDeviation="3.5" result="blur" />
          <feMerge>
            <feMergeNode in="blur"/>
            <feMergeNode in="SourceGraphic"/>
          </feMerge>
        </filter>
        <filter id="glow-rose" x="-30%" y="-30%" width="160%" height="160%">
          <feGaussianBlur stdDeviation="4.5" result="blur" />
          <feMerge>
            <feMergeNode in="blur"/>
            <feMergeNode in="SourceGraphic"/>
          </feMerge>
        </filter>
        <marker id="arrow-cyan" viewBox="0 0 10 10" refX="6" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
          <path d="M 0 1 L 10 5 L 0 9 z" fill="#00D9FF"/>
        </marker>
        <marker id="arrow-rose" viewBox="0 0 10 10" refX="6" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
          <path d="M 0 1 L 10 5 L 0 9 z" fill="#FF4568"/>
        </marker>
      </defs>
    `;

    // 1. Draw Links (Edges) with animated particles
    let linksHtml = '';
    const links = this.generateLinks(routingAllocations);

    links.forEach((link, idx) => {
      const pathId = `topo-path-${idx}`;
      const pathData = `M ${link.x1} ${link.y1} C ${(link.x1 + link.x2)/2} ${link.y1}, ${(link.x1 + link.x2)/2} ${link.y2}, ${link.x2} ${link.y2}`;

      let stroke = 'rgba(148, 163, 184, 0.16)';
      let strokeWidth = 1.5;
      let strokeDash = 'none';
      let isFlowActive = false;
      let isFallback = false;
      let isCongested = false;
      let particleColor = '#00D9FF';

      if (link.status && link.status.includes('active')) {
        isFlowActive = true;
        if (link.status.includes('fallback')) {
          isFallback = true;
          stroke = 'rgba(255, 69, 104, 0.85)';
          strokeWidth = 2.8;
          strokeDash = '6 4';
          particleColor = '#FF4568';
        } else if (link.status.includes('congested')) {
          isCongested = true;
          stroke = '#FFB547';
          strokeWidth = 3;
          strokeDash = '6 4';
          particleColor = '#FFB547';
        } else {
          stroke = '#00D9FF';
          strokeWidth = 2.5;
          particleColor = '#00D9FF';
        }
      }

      // Base Link Path (ALWAYS fill="none" to prevent black bat-wings)
      linksHtml += `
        <path id="${pathId}" class="topo-edge ${link.status}"
              d="${pathData}"
              data-from="${link.from}" data-to="${link.to}"
              fill="none" stroke="${stroke}" stroke-width="${strokeWidth}"
              stroke-dasharray="${strokeDash}"
              style="pointer-events:stroke;" />
      `;

      // If flow is actively passing, render glowing particle travelling along Bezier curve
      if (isFlowActive) {
        const animDur = isCongested ? '2.8s' : '1.8s';
        linksHtml += `
          <circle r="3.2" fill="${particleColor}" filter="url(#glow-cyan)">
            <animateMotion dur="${animDur}" repeatCount="indefinite" path="${pathData}" />
          </circle>
          <circle r="2" fill="#ffffff">
            <animateMotion dur="${animDur}" repeatCount="indefinite" path="${pathData}" />
          </circle>
        `;

        // Optional flow pill at link midpoint if substantial traffic
        if (link.flow && link.flow > 0) {
          const midX = (link.x1 + link.x2) / 2;
          const midY = (link.y1 + link.y2) / 2 - 8;
          linksHtml += `
            <g transform="translate(${midX}, ${midY})" style="pointer-events:none;">
              <rect x="-30" y="-8" width="60" height="15" rx="3" fill="#0A1222" stroke="${stroke}" stroke-width="1" opacity="0.9"/>
              <text x="0" y="3" fill="#f8fafc" text-anchor="middle" font-family="var(--font-mono, monospace)" font-size="8.5px" font-weight="600">
                ${Math.round(link.flow).toLocaleString()} req/s
              </text>
            </g>
          `;
        }
      }
    });

    // 2. Draw Nodes (Regions, Servers, Origin)
    let nodesHtml = '';
    Object.entries(this.nodes).forEach(([key, node]) => {
      let nodePrimary = '#397BFF';
      let nodeGlow = 'glow-cyan';
      let badgeLabel = node.type.toUpperCase();

      if (node.type === 'region') {
        nodePrimary = '#00D9FF';
        badgeLabel = 'INGRESS';
      } else if (node.type === 'server') {
        if (!node.healthy) {
          nodePrimary = '#FF4568';
          nodeGlow = 'glow-rose';
          badgeLabel = 'OUTAGE';
        } else {
          nodePrimary = '#00F5A0';
          nodeGlow = 'glow-emerald';
          badgeLabel = 'EDGE POP';
        }
      } else if (node.type === 'origin') {
        nodePrimary = '#A78BFA';
        badgeLabel = 'ORIGIN DC';
      }

      // Capacity gauge for servers
      let gaugeHtml = '';
      if (node.type === 'server') {
        const cap = node.capacity || 5000;
        const load = node.healthy ? (node.allocated || 0) : 0;
        const pct = Math.min(100, Math.round((load / cap) * 100));
        const r = 26;
        const circum = 2 * Math.PI * r;
        const offset = circum - (circum * pct / 100);
        let gaugeColor = '#00F5A0';
        if (pct > 85) gaugeColor = '#FF4568';
        else if (pct > 65) gaugeColor = '#FFB547';

        gaugeHtml = `
          <!-- Server Gauge Ring Background -->
          <circle r="${r}" fill="none" stroke="rgba(255, 255, 255, 0.08)" stroke-width="3.5" />
          <!-- Server Gauge Ring Fill -->
          <circle r="${r}" fill="none" stroke="${gaugeColor}" stroke-width="3.5"
                  stroke-dasharray="${circum}" stroke-dashoffset="${offset}"
                  stroke-linecap="round" transform="rotate(-90)" />
        `;
      }

      nodesHtml += `
        <g class="topo-node" data-id="${key}" transform="translate(${node.x}, ${node.y})" style="cursor:pointer;">
          <!-- Outer Pulse/Aura -->
          <circle r="30" fill="${nodePrimary}" fill-opacity="0.08" />
          ${gaugeHtml}
          <!-- Core Housing -->
          <circle r="20" fill="#0A1222" stroke="${nodePrimary}" stroke-width="1.8" filter="url(#${nodeGlow})" />
          <!-- Core Jewel -->
          <circle r="7" fill="${nodePrimary}" />
          <!-- High-Contrast Title Text -->
          <text y="-32" fill="#f8fafc" text-anchor="middle" font-family="var(--font-sans, sans-serif)" font-size="12px" font-weight="700" style="text-shadow: 0 1px 4px rgba(0,0,0,0.9);">
            ${node.label}
          </text>
          <!-- High-Contrast Telemetry Subtitle -->
          <text y="40" class="sub" fill="#94a3b8" text-anchor="middle" font-family="var(--font-mono, monospace)" font-size="9.5px" font-weight="500" style="text-shadow: 0 1px 3px rgba(0,0,0,0.9);">
            ${node.type === 'server' && node.healthy ? `${Math.round(node.allocated || 0).toLocaleString()} / ${node.capacity.toLocaleString()} req/s` : node.sub}
          </text>
        </g>
      `;
    });

    const fullSvg = `
      ${defsHtml}
      <g class="topo-links-layer">
        ${linksHtml}
      </g>
      <g class="topo-nodes-layer">
        ${nodesHtml}
      </g>
    `;

    targets.forEach(svg => {
      svg.innerHTML = fullSvg;
      // Attach click listeners
      svg.querySelectorAll('.topo-node').forEach(elem => {
        elem.addEventListener('click', () => {
          const id = elem.getAttribute('data-id');
          if (this.onNodeClick && this.nodes[id]) {
            this.onNodeClick(this.nodes[id]);
          }
        });
      });
    });
  },

  getRegionKey(name) {
    const s = String(name).toLowerCase();
    if (s.includes('pune')) return 'reg-pune';
    if (s.includes('mumbai')) return 'reg-mumbai';
    if (s.includes('delhi')) return 'reg-delhi';
    if (s.includes('bangalore')) return 'reg-bangalore';
    if (s.includes('hyderabad')) return 'reg-hyderabad';
    return null;
  },

  getServerKey(identifier) {
    const s = String(identifier).toLowerCase();
    if (s.includes('pune')) return 'srv-pune';
    if (s.includes('mumbai')) return 'srv-mumbai';
    if (s.includes('delhi')) return 'srv-delhi';
    if (s.includes('bangalore')) return 'srv-bangalore';
    if (s.includes('origin')) return 'origin';
    return null;
  },

  generateLinks(allocations) {
    const baseLinks = [
      // Pune Region Links
      { from: 'Pune', to: 'Pune Server', fromKey: 'reg-pune', toKey: 'srv-pune', x1: 130, y1: 70, x2: 530, y2: 85 },
      { from: 'Pune', to: 'Mumbai Server', fromKey: 'reg-pune', toKey: 'srv-mumbai', x1: 130, y1: 70, x2: 530, y2: 185 },

      // Mumbai Region Links
      { from: 'Mumbai', to: 'Mumbai Server', fromKey: 'reg-mumbai', toKey: 'srv-mumbai', x1: 130, y1: 155, x2: 530, y2: 185 },
      { from: 'Mumbai', to: 'Pune Server', fromKey: 'reg-mumbai', toKey: 'srv-pune', x1: 130, y1: 155, x2: 530, y2: 85 },

      // Delhi Region Links
      { from: 'Delhi', to: 'Delhi Server', fromKey: 'reg-delhi', toKey: 'srv-delhi', x1: 130, y1: 240, x2: 530, y2: 285 },
      { from: 'Delhi', to: 'Mumbai Server', fromKey: 'reg-delhi', toKey: 'srv-mumbai', x1: 130, y1: 240, x2: 530, y2: 185 },

      // Bangalore Region Links
      { from: 'Bangalore', to: 'Bangalore Server', fromKey: 'reg-bangalore', toKey: 'srv-bangalore', x1: 130, y1: 325, x2: 530, y2: 385 },
      { from: 'Bangalore', to: 'Pune Server', fromKey: 'reg-bangalore', toKey: 'srv-pune', x1: 130, y1: 325, x2: 530, y2: 85 },

      // Hyderabad Region Links
      { from: 'Hyderabad', to: 'Bangalore Server', fromKey: 'reg-hyderabad', toKey: 'srv-bangalore', x1: 130, y1: 410, x2: 530, y2: 385 },
      { from: 'Hyderabad', to: 'Pune Server', fromKey: 'reg-hyderabad', toKey: 'srv-pune', x1: 130, y1: 410, x2: 530, y2: 85 },

      // Edge Servers to Origin (Fallback)
      { from: 'Pune Server', to: 'Origin Server', fromKey: 'srv-pune', toKey: 'origin', x1: 530, y1: 85, x2: 830, y2: 235 },
      { from: 'Mumbai Server', to: 'Origin Server', fromKey: 'srv-mumbai', toKey: 'origin', x1: 530, y1: 185, x2: 830, y2: 235 },
      { from: 'Delhi Server', to: 'Origin Server', fromKey: 'srv-delhi', toKey: 'origin', x1: 530, y1: 285, x2: 830, y2: 235 },
      { from: 'Bangalore Server', to: 'Origin Server', fromKey: 'srv-bangalore', toKey: 'origin', x1: 530, y1: 385, x2: 830, y2: 235 }
    ];

    if (allocations && allocations.length > 0) {
      return baseLinks.map(l => {
        const matchingAlloc = allocations.find(a => {
          const from = a.from || a.from_node || a.region_name || '';
          const to = a.to || a.to_node || a.server_name || '';
          const flow = a.flow ?? a.allocated_traffic ?? 0;
          return from.toLowerCase().includes(l.from.toLowerCase()) && 
                 to.toLowerCase().includes(l.to.toLowerCase()) && 
                 flow > 0;
        });

        const isOrigin = l.to.toLowerCase().includes('origin');
        let status = 'topo-edge';
        let flow = 0;

        if (matchingAlloc) {
          flow = matchingAlloc.flow ?? matchingAlloc.allocated_traffic ?? 0;
          status = isOrigin ? 'fallback active' : 'active';
        }

        return { ...l, status, flow };
      });
    }

    return baseLinks.map(l => ({ ...l, status: 'active', flow: 0 }));
  }
};
