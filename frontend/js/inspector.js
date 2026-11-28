/**
 * Routing Decision Inspector & Step-by-Step Demonstration Controller
 * Enables evaluators to pause the simulation, freeze network state,
 * inspect incoming requests, capacities, and step through genuine C++ algorithm calculations.
 */

import { ApiService } from './api.js';
import { GraphVisualizer } from './graph_visualizer.js';

export const Inspector = {
  currentSnapshot: null,
  currentTrace: null,
  currentStepIndex: 0,
  selectedRegion: 'Pune',
  autoPlayTimer: null,
  isPlaying: false,
  playbackSpeed: 1.0,

  init() {
    this.bindEvents();
    GraphVisualizer.init();
  },

  bindEvents() {
    // 0. Region Pills Selector
    const regionPills = document.querySelectorAll('#inspectorRegionPills .region-pill');
    regionPills.forEach(pill => {
      pill.addEventListener('click', () => {
        const reg = pill.getAttribute('data-region');
        if (reg) {
          this.selectedRegion = reg;
          regionPills.forEach(p => p.classList.toggle('active', p === pill));
          this.renderCandidates();
        }
      });
    });

    // 0b. Workstation Tab Switcher
    const workstationTabs = document.querySelectorAll('.workstation-tab');
    workstationTabs.forEach(tab => {
      tab.addEventListener('click', () => {
        const target = tab.getAttribute('data-target');
        workstationTabs.forEach(t => {
          const isActive = (t === tab);
          t.classList.toggle('active', isActive);
          t.classList.toggle('btn-primary', isActive);
          t.classList.toggle('btn-outline', !isActive);
        });
        document.querySelectorAll('.inspector-tab-panel').forEach(p => {
          p.style.display = p.id === target ? 'block' : 'none';
        });
      });
    });

    // 1. Tick Selector
    const tickSelect = document.getElementById('inspectorTickSelect');
    if (tickSelect) {
      tickSelect.addEventListener('change', (e) => {
        const val = e.target.value;
        if (val === 'latest') {
          this.loadSnapshot(null);
        } else {
          this.loadSnapshot(parseInt(val, 10));
        }
      });
    }

    // 2. Replay Strategy Selector & Button
    const btnReplay = document.getElementById('btnInspectorReplay');
    if (btnReplay) {
      btnReplay.addEventListener('click', () => this.handleReplay());
    }

    // 3. Step Controls
    const btnPrev = document.getElementById('btnTracePrev');
    if (btnPrev) {
      btnPrev.addEventListener('click', () => this.prevStep());
    }

    const btnNext = document.getElementById('btnTraceNext');
    if (btnNext) {
      btnNext.addEventListener('click', () => this.nextStep());
    }

    const btnStart = document.getElementById('btnTraceStart');
    if (btnStart) {
      btnStart.addEventListener('click', () => this.jumpToStep(0));
    }

    const btnEnd = document.getElementById('btnTraceEnd');
    if (btnEnd) {
      btnEnd.addEventListener('click', () => {
        if (this.currentTrace && this.currentTrace.steps) {
          this.jumpToStep(this.currentTrace.steps.length - 1);
        }
      });
    }

    const btnPlay = document.getElementById('btnTracePlay');
    if (btnPlay) {
      btnPlay.addEventListener('click', () => this.toggleAutoPlay());
    }

    const speedSelect = document.getElementById('inspectorSpeedSelect');
    if (speedSelect) {
      speedSelect.addEventListener('change', (e) => {
        this.playbackSpeed = parseFloat(e.target.value) || 1.0;
        if (this.isPlaying) {
          this.stopAutoPlay();
          this.startAutoPlay();
        }
      });
    }

    // 4. Refresh Button
    const btnRefresh = document.getElementById('btnRefreshInspector');
    if (btnRefresh) {
      btnRefresh.addEventListener('click', () => {
        this.refresh();
        if (window.showToast) window.showToast('Inspector refreshed with latest simulation snapshot.', 'info');
      });
    }

    // 5. Analysis Panel Expand/Collapse Toggle
    const btnExpand = document.getElementById('btnToggleAnalysisExpand');
    if (btnExpand) {
      btnExpand.addEventListener('click', () => this.toggleRightPanelExpand());
    }

    // Keyboard shortcuts for stepper: Left / Right arrows
    document.addEventListener('keydown', (e) => {
      const inspectorView = document.getElementById('view-inspector');
      if (inspectorView && inspectorView.classList.contains('active')) {
        if (e.key === 'ArrowRight') {
          e.preventDefault();
          this.nextStep();
        } else if (e.key === 'ArrowLeft') {
          e.preventDefault();
          this.prevStep();
        }
      }
    });
  },

  toggleRightPanelExpand() {
    const chamberGrid = document.querySelector('.inspector-chamber-grid');
    const btn = document.getElementById('btnToggleAnalysisExpand');
    const text = document.getElementById('textAnalysisExpand');
    const icon = document.getElementById('iconAnalysisExpand');
    if (!chamberGrid) return;

    const isExpanded = chamberGrid.classList.toggle('right-panel-expanded');
    if (text) text.textContent = isExpanded ? 'Collapse' : 'Expand View';
    if (btn) {
      if (isExpanded) {
        btn.classList.remove('btn-outline');
        btn.classList.add('btn-primary');
        btn.setAttribute('title', 'Collapse back to standard 3-panel split');
        if (icon) {
          icon.innerHTML = '<polyline points="4 14 10 14 10 20"/><polyline points="20 10 14 10 14 4"/><line x1="14" y1="10" x2="21" y2="3"/><line x1="3" y1="21" x2="10" y2="14"/>';
        }
      } else {
        btn.classList.remove('btn-primary');
        btn.classList.add('btn-outline');
        btn.setAttribute('title', 'Expand panel to read full explanation and residual arc transitions');
        if (icon) {
          icon.innerHTML = '<polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/>';
        }
      }
    }

    if (window.GraphVisualizer && typeof window.GraphVisualizer.renderStep === 'function') {
      setTimeout(() => {
        window.GraphVisualizer.renderStep(this.currentStepIndex || 0);
      }, 260);
    }
  },

  async refresh() {
    await this.refreshHistoryDropdown();
    await this.loadSnapshot(null);
    this.fitGraph();
  },

  fitGraph() {
    if (GraphVisualizer && GraphVisualizer.fitToScreen) {
      setTimeout(() => GraphVisualizer.fitToScreen(), 80);
    }
  },

  async refreshHistoryDropdown() {
    try {
      const history = await ApiService.getInspectorHistory();
      const tickSelect = document.getElementById('inspectorTickSelect');
      if (!tickSelect) return;

      const currentVal = tickSelect.value;
      tickSelect.innerHTML = '<option value="latest">Latest Frozen Tick</option>';

      // Render descending order (most recent first)
      for (let i = history.length - 1; i >= 0; --i) {
        const h = history[i];
        const opt = document.createElement('option');
        opt.value = h.tick;
        const outText = h.failed_servers && h.failed_servers.length > 0 ? ` [${h.failed_servers.join(',')}]` : '';
        const congText = h.has_congestion ? ' [Congested]' : '';
        opt.textContent = `Tick #${h.tick} (${h.total_demand.toLocaleString()} req/s - ${h.strategy})${outText}${congText}`;
        tickSelect.appendChild(opt);
      }

      if (currentVal && currentVal !== 'latest') {
        tickSelect.value = currentVal;
      }
    } catch (e) {
      console.warn('Failed to load history dropdown:', e);
    }
  },

  async loadSnapshot(tick = null) {
    this.stopAutoPlay();
    const loadingElem = document.getElementById('inspectorLoading');
    if (loadingElem) loadingElem.style.display = 'flex';

    try {
      let data;
      if (tick !== null) {
        data = await ApiService.getInspectorSnapshot(tick);
      } else {
        data = await ApiService.getInspectorLatest();
      }

      this.currentSnapshot = data.snapshot;
      this.currentTrace = data.trace;
      this.currentStepIndex = 0;

      // Load into Interactive Graph Execution Visualizer
      GraphVisualizer.loadTrace(this.currentTrace);

      // Update Header Info
      this.renderHeader();

      // Render Network & Ingress Snapshot
      this.renderSnapshot();

      // Render Region Candidate Investigator Matrix
      this.renderCandidates();

      // Render Step Timeline list
      this.renderTimeline();

      // Render Current Step
      this.renderStep(0);

      // Render Final Decision Table
      this.renderFinalDecision();

      // Sync Replay Strategy Select
      const stratSelect = document.getElementById('inspectorReplayStrategy');
      if (stratSelect && this.currentSnapshot) {
        stratSelect.value = this.currentSnapshot.strategy || 'Min-Cost Max-Flow';
      }
    } catch (err) {
      console.error('Failed to load snapshot in inspector:', err);
      // Fallback to Demo Data Structure as requested in Section 10
      this.loadDemoFallback();
      if (window.showToast) window.showToast('Backend snapshot unavailable. Loaded demo trace for offline visualization.', 'warning');
    } finally {
      if (loadingElem) loadingElem.style.display = 'none';
    }
  },

  loadDemoFallback() {
    const demoInd = document.getElementById('demoDataIndicator');
    if (demoInd) demoInd.style.display = 'flex';

    this.currentSnapshot = this.getDemoSnapshot();
    this.currentTrace = this.getDemoTrace();
    this.currentStepIndex = 0;

    GraphVisualizer.loadTrace(this.currentTrace);
    this.renderHeader();
    this.renderSnapshot();
    this.renderCandidates();
    this.renderTimeline();
    this.renderStep(0);
    this.renderFinalDecision();
  },

  getDemoSnapshot() {
    return {
      tick: 1397,
      strategy: 'Min-Cost Max-Flow',
      decision_reason: 'NORMAL',
      sim_time_sec: 120,
      total_demand: 10997,
      demands: {
        Pune: 2338,
        Mumbai: 3266,
        Delhi: 1872,
        Bangalore: 2115,
        Hyderabad: 1406
      },
      failed_servers: [],
      congestion_spec: 'none',
      routing: {
        totalTrafficRouted: 10997,
        edgeTrafficRouted: 10997,
        originTrafficRouted: 0,
        totalRoutingCost: 165970.55,
        averageLatencyMs: 6.15,
        serverLoads: {
          'Pune Server': 4500,
          'Mumbai Server': 4500,
          'Delhi Server': 2000,
          'Bangalore Server': 2000
        },
        serverUtilPct: {
          'Pune Server': 90.0,
          'Mumbai Server': 75.0,
          'Delhi Server': 44.4,
          'Bangalore Server': 40.0
        },
        allocations: [
          { from: 'Pune', to: 'Pune Server', flow: 2338, unitCost: 9.50, totalCost: 22211.00 },
          { from: 'Mumbai', to: 'Mumbai Server', flow: 3266, unitCost: 7.50, totalCost: 24495.00 },
          { from: 'Delhi', to: 'Delhi Server', flow: 1872, unitCost: 10.50, totalCost: 19656.00 },
          { from: 'Bangalore', to: 'Bangalore Server', flow: 2115, unitCost: 8.90, totalCost: 18823.50 },
          { from: 'Hyderabad', to: 'Bangalore Server', flow: 1406, unitCost: 11.20, totalCost: 15747.20 }
        ],
        explanation: 'Demo trace: Minimum-Cost Maximum-Flow — Global Minimum-Cost Solution achieved with zero origin DC fallback spillover.'
      },
      candidates_by_region: {
        Pune: [
          {
            server: 'Pune Server',
            flow_allocated: 2338,
            allocation_pct: 100.0,
            server_healthy: true,
            is_origin: false,
            link_effective_latency_ms: 5.0,
            link_base_latency_ms: 5.0,
            link_congestion_ms: 0,
            link_bandwidth_capacity: 5000,
            link_remaining_bandwidth: 2662,
            link_allocated_flow: 2338,
            link_utilization_pct: 46.8,
            server_existing_load: 4500,
            server_total_capacity: 5000,
            server_utilization_pct: 90.0,
            cache_hit_ratio: 0.95,
            cost_formula: { unit_cost: 9.50, formula_string: 'C = 1.0(5.0) + 1.5(2.0) + (1-0.95)(20.0)' },
            eligibility: 'FEASIBLE'
          },
          {
            server: 'Mumbai Server',
            flow_allocated: 0,
            allocation_pct: 0.0,
            server_healthy: true,
            is_origin: false,
            link_effective_latency_ms: 12.0,
            link_base_latency_ms: 12.0,
            link_congestion_ms: 0,
            link_bandwidth_capacity: 6000,
            link_remaining_bandwidth: 6000,
            link_allocated_flow: 0,
            link_utilization_pct: 0,
            server_existing_load: 4500,
            server_total_capacity: 6000,
            server_utilization_pct: 75.0,
            cache_hit_ratio: 0.90,
            cost_formula: { unit_cost: 17.00, formula_string: 'C = 1.0(12.0) + 1.5(2.0) + (1-0.90)(20.0)' },
            eligibility: 'FEASIBLE'
          },
          {
            server: 'Origin Server',
            flow_allocated: 0,
            allocation_pct: 0.0,
            server_healthy: true,
            is_origin: true,
            link_effective_latency_ms: 100.0,
            link_base_latency_ms: 100.0,
            link_congestion_ms: 0,
            link_bandwidth_capacity: 99999,
            link_remaining_bandwidth: 99999,
            link_allocated_flow: 0,
            link_utilization_pct: 0,
            server_existing_load: 0,
            server_total_capacity: 99999,
            server_utilization_pct: 0,
            cache_hit_ratio: 0.0,
            cost_formula: { unit_cost: 177.50, formula_string: 'Origin DC Penalty' },
            eligibility: 'FALLBACK_STANDBY'
          }
        ]
      }
    };
  },

  getDemoTrace() {
    return {
      strategy: 'Min-Cost Max-Flow',
      totalSteps: 5,
      finalExplanation: 'Successive shortest path Dijkstra loop terminated. Global minimum cost 165,970.55 pts achieved.',
      initialNodes: [
        { id: 0, name: 'Source (S)', type: 'SOURCE' },
        { id: 1, name: 'Pune', type: 'REGION' },
        { id: 2, name: 'Mumbai', type: 'REGION' },
        { id: 3, name: 'Delhi', type: 'REGION' },
        { id: 4, name: 'Bangalore', type: 'REGION' },
        { id: 5, name: 'Hyderabad', type: 'REGION' },
        { id: 6, name: 'Pune Server', type: 'SERVER' },
        { id: 7, name: 'Mumbai Server', type: 'SERVER' },
        { id: 8, name: 'Delhi Server', type: 'SERVER' },
        { id: 9, name: 'Bangalore Server', type: 'SERVER' },
        { id: 10, name: 'Origin Server', type: 'ORIGIN' },
        { id: 11, name: 'Sink (T)', type: 'SINK' }
      ],
      initialEdges: [
        { fromName: 'Source (S)', toName: 'Pune', capacity: 2338, isReverse: false, unitCost: 0, label: 'Source -> Pune' },
        { fromName: 'Source (S)', toName: 'Mumbai', capacity: 3266, isReverse: false, unitCost: 0, label: 'Source -> Mumbai' },
        { fromName: 'Pune', toName: 'Pune Server', capacity: 5000, isReverse: false, unitCost: 9.50, label: 'Pune -> Pune Server' },
        { fromName: 'Mumbai', toName: 'Mumbai Server', capacity: 5000, isReverse: false, unitCost: 7.50, label: 'Mumbai -> Mumbai Server' },
        { fromName: 'Pune Server', toName: 'Sink (T)', capacity: 5000, isReverse: false, unitCost: 0, label: 'Pune Server -> Sink' },
        { fromName: 'Mumbai Server', toName: 'Sink (T)', capacity: 6000, isReverse: false, unitCost: 0, label: 'Mumbai Server -> Sink' }
      ],
      steps: [
        {
          stepNumber: 1,
          phase: 'GRAPH_INIT',
          action: 'Residual Flow Graph Initialized',
          description: 'Constructed layered residual flow graph with 12 nodes and forward/reverse edges. Initialized Johnson dual potentials pi(v) = 0 for all nodes.',
          bottleneckFlow: 0,
          pathNodeNames: [],
          edgeUpdates: [],
          details: { total_nodes: '12', target_flow: '10997 req/s', super_source: 'Source (S)', super_sink: 'Sink (T)' }
        },
        {
          stepNumber: 2,
          phase: 'PATH_SEARCH',
          action: 'Dijkstra Shortest Path Search (Iteration #1)',
          description: 'Dijkstra searched residual flow graph with Johnson reduced costs c^pi(u,v) = c(u,v) + pi(u) - pi(v) >= 0. Discovered minimum reduced distance path to Sink with dist=750.',
          bottleneckFlow: 0,
          pathNodeNames: ['Source (S)', 'Mumbai', 'Mumbai Server', 'Sink (T)'],
          edgeUpdates: [],
          details: { path_reduced_distance: '750', min_dist_to_sink: '750' }
        },
        {
          stepNumber: 3,
          phase: 'FLOW_AUGMENT',
          action: 'Augmenting Path #1 Pushed (1500 req/s)',
          description: 'Augmented 1500 req/s along path Source (S) -> Mumbai -> Mumbai Server -> Sink (T). Updated forward residual capacity and created reverse residual capacity for rerouting.',
          bottleneckFlow: 1500,
          cumulativeFlow: 1500,
          pathCost: 7.50,
          incrementalPathCost: 11250,
          cumulativeObjectiveCost: 11250,
          pathNodeNames: ['Source (S)', 'Mumbai', 'Mumbai Server', 'Sink (T)'],
          edgeUpdates: [
            { fromName: 'Source (S)', toName: 'Mumbai', prevFlow: 0, newFlow: 1500, prevResidual: 3266, newResidual: 1766, isReverse: false, reducedCost: 0, label: 'Source -> Mumbai' },
            { fromName: 'Mumbai', toName: 'Mumbai Server', prevFlow: 0, newFlow: 1500, prevResidual: 5000, newResidual: 3500, isReverse: false, reducedCost: 750, label: 'Mumbai -> Mumbai Server' },
            { fromName: 'Mumbai Server', toName: 'Sink (T)', prevFlow: 0, newFlow: 1500, prevResidual: 1500, newResidual: 0, isReverse: false, reducedCost: 0, label: 'Mumbai Server -> Sink [Band 1]' }
          ],
          details: { bottleneck_capacity: '1500 req/s', cumulative_routed_flow: '1500 req/s', path_true_unit_cost: '7.50 pts/req' }
        },
        {
          stepNumber: 4,
          phase: 'POTENTIAL_UPDATE',
          action: 'Johnson Dual Potentials Updated (Iteration #1)',
          description: "Shifted potentials pi'(v) = pi(v) + dist(v). Guarantees reduced cost c^pi'(u,v) >= 0 for all residual edges in subsequent priority-queue searches.",
          bottleneckFlow: 0,
          pathNodeNames: [],
          edgeUpdates: [],
          potentialShifts: [
            { nodeName: 'Mumbai Server', prevPi: 0, dist: 750, updatedPi: 750, changed: true },
            { nodeName: 'Pune Server', prevPi: 0, dist: 950, updatedPi: 950, changed: true },
            { nodeName: 'Sink (T)', prevPi: 0, dist: 750, updatedPi: 750, changed: true }
          ],
          details: { dist_sink: '750', potentials_formula: "pi'(v) = pi(v) + dist(v)" }
        },
        {
          stepNumber: 5,
          phase: 'TERMINATION',
          action: 'MCMF Completed: Target traffic flow satisfied',
          description: 'Terminated successive augmentation loop with 12 path augmentations. Delivered 10997 req/s at global minimum routing cost of 165,970.55 pts.',
          bottleneckFlow: 0,
          pathNodeNames: [],
          edgeUpdates: [],
          details: { total_flow_delivered: '10997 req/s', total_continuous_cost: '165970.55 pts', total_iterations: '12' }
        }
      ]
    };
  },

  async handleReplay() {
    const stratSelect = document.getElementById('inspectorReplayStrategy');
    if (!stratSelect || !this.currentSnapshot) return;

    const strategy = stratSelect.value;
    const tick = this.currentSnapshot.tick;

    if (window.showToast) window.showToast(`Replaying Tick #${tick} with ${strategy}...`, 'info');

    try {
      const data = await ApiService.replayInspector(
        tick,
        strategy,
        this.currentSnapshot.demands,
        this.currentSnapshot.failed_servers,
        this.currentSnapshot.congestion_spec
      );

      this.currentTrace = data.trace;
      this.currentStepIndex = 0;
      this.currentSnapshot.strategy = strategy;
      this.currentSnapshot.routing = data.routing;

      // Load into Interactive Graph Execution Visualizer
      GraphVisualizer.loadTrace(this.currentTrace);

      this.renderHeader();
      this.renderTimeline();
      this.renderCandidates();
      this.renderStep(0);
      this.renderFinalDecision();

      if (window.showToast) window.showToast(`Replay complete! Generated ${data.trace.totalSteps} execution steps.`, 'success');
    } catch (err) {
      console.error('Replay error:', err);
      if (window.showToast) window.showToast('Replay failed: ' + err.message, 'error');
    }
  },

  renderHeader() {
    if (!this.currentSnapshot) return;

    const tickBadge = document.getElementById('inspectorTickBadge');
    if (tickBadge) tickBadge.textContent = `Tick #${this.currentSnapshot.tick}`;

    const stratBadge = document.getElementById('inspectorStrategyBadge');
    if (stratBadge) stratBadge.textContent = this.currentSnapshot.strategy || 'Min-Cost Max-Flow';

    const demandBadge = document.getElementById('inspectorHeaderDemand');
    if (demandBadge) {
      const dem = this.currentSnapshot.total_demand || (this.currentSnapshot.demands ? Object.values(this.currentSnapshot.demands).reduce((a, b) => a + b, 0) : 0);
      demandBadge.textContent = `Snapshot Demand: ${Math.round(dem).toLocaleString()} req/s`;
    }

    const reasonBadge = document.getElementById('inspectorReasonBadge');
    if (reasonBadge) {
      const r = this.currentSnapshot.decision_reason || 'NORMAL';
      reasonBadge.textContent = `Trigger: ${r}`;
      if (r.includes('FAILURE')) {
        reasonBadge.className = 'badge badge-rose';
      } else if (r.includes('RECOVERY')) {
        reasonBadge.className = 'badge badge-emerald';
      } else if (r.includes('CONGESTION') || r.includes('SPIKE')) {
        reasonBadge.className = 'badge badge-amber';
      } else {
        reasonBadge.className = 'badge badge-blue';
      }
    }

    // Section B: Populate Snapshot Summary Row
    const sDemand = document.getElementById('summaryIncomingDemand');
    const sAllocated = document.getElementById('summaryAllocatedFlow');
    const sAug = document.getElementById('summaryAugmentations');
    const sServers = document.getElementById('summaryCandidateServers');
    const sStatus = document.getElementById('summaryAlgorithmStatus');
    const sCost = document.getElementById('summaryTotalCost');

    const routing = this.currentSnapshot.routing || {};
    const dem = this.currentSnapshot.total_demand || (this.currentSnapshot.demands ? Object.values(this.currentSnapshot.demands).reduce((a, b) => a + b, 0) : 0);
    const totalAlloc = routing.totalTrafficRouted || dem;
    const totalCost = routing.totalRoutingCost || 0;
    const augCount = this.currentTrace && this.currentTrace.steps
      ? this.currentTrace.steps.filter(s => s.phase && s.phase.includes('AUGMENT')).length
      : 12;

    if (sDemand) sDemand.textContent = `${Math.round(dem).toLocaleString()} req/s`;
    if (sAllocated) sAllocated.textContent = `${Math.round(totalAlloc).toLocaleString()} req/s`;
    if (sAug) sAug.textContent = `${augCount} paths`;
    if (sServers) sServers.textContent = '5 Nodes (4 Edge + 1 DC)';
    if (sStatus) sStatus.textContent = 'Completed (Global Optimum)';
    if (sCost) sCost.textContent = `${totalCost.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} pts`;

    // Ensure Demo indicator is hidden when live snapshot data is loaded
    const demoInd = document.getElementById('demoDataIndicator');
    if (demoInd) demoInd.style.display = 'none';

    const timeDisplay = document.getElementById('inspectorTimeDisplay');
    if (timeDisplay) {
      const s = this.currentSnapshot.sim_time_sec || 0;
      const m = Math.floor(s / 60).toString().padStart(2, '0');
      const sec = (s % 60).toString().padStart(2, '0');
      timeDisplay.textContent = `${m}:${sec} elapsed`;
    }
  },

  renderSnapshot() {
    if (!this.currentSnapshot) return;

    // A. Regional Incoming Demand
    const demandList = document.getElementById('inspectorDemandsList');
    if (demandList) {
      demandList.innerHTML = '';
      const demands = this.currentSnapshot.demands || {};
      const total = this.currentSnapshot.total_demand || Object.values(demands).reduce((a, b) => a + b, 0);

      for (const [reg, dem] of Object.entries(demands)) {
        const pct = total > 0 ? ((dem / total) * 100).toFixed(1) : 0;
        const item = document.createElement('div');
        item.style.marginBottom = '8px';
        item.innerHTML = `
          <div style="display:flex; justify-content:space-between; font-size:0.8rem; margin-bottom:3px;">
            <span style="font-weight:600; color:var(--text-primary);">${reg}</span>
            <span style="font-family:var(--font-mono); color:var(--accent-blue);">${dem.toLocaleString()} req/s (${pct}%)</span>
          </div>
          <div class="progress-bar">
            <div class="progress-fill" style="width: ${pct}%; background:var(--accent-blue);"></div>
          </div>
        `;
        demandList.appendChild(item);
      }

      const totalElem = document.getElementById('inspectorTotalDemand');
      if (totalElem) totalElem.textContent = `${total.toLocaleString()} req/s`;
    }

    // B. Server Health & Capacities
    const serverList = document.getElementById('inspectorServersList');
    if (serverList) {
      serverList.innerHTML = '';
      const failed = new Set(this.currentSnapshot.failed_servers || []);
      const serverLoads = (this.currentSnapshot.routing && this.currentSnapshot.routing.serverLoads) || {};
      const serverUtils = (this.currentSnapshot.routing && this.currentSnapshot.routing.serverUtilPct) || {};

      // Derive servers dynamically from snapshot topology
      let serversConfig = [];
      const candsMap = this.currentSnapshot.candidates_by_region || {};
      const firstReg = Object.keys(candsMap)[0];
      if (firstReg && candsMap[firstReg]) {
        serversConfig = candsMap[firstReg]
          .filter(c => !c.is_origin)
          .map(c => ({ name: c.server, cap: c.server_total_capacity }));
      }
      if (serversConfig.length === 0) {
        serversConfig = Object.keys(serverLoads).filter(k => k !== 'Origin Server').map(k => ({
          name: k,
          cap: k.includes('Mumbai') ? 6000 : (k.includes('Delhi') ? 4500 : 5000)
        }));
      }

      for (const s of serversConfig) {
        const isOffline = failed.has(s.name);
        const load = serverLoads[s.name] || 0;
        const util = serverUtils[s.name] || (isOffline ? 0 : (load / s.cap * 100));

        const item = document.createElement('div');
        item.style.marginBottom = '8px';
        item.innerHTML = `
          <div style="display:flex; justify-content:space-between; align-items:center; font-size:0.8rem; margin-bottom:3px;">
            <span style="font-weight:600; color:var(--text-primary);">${s.name}</span>
            <span class="badge ${isOffline ? 'badge-rose' : 'badge-emerald'}" style="font-size:0.65rem; padding:1px 6px;">
              ${isOffline ? 'FAILED / OFFLINE' : 'ACTIVE ONLINE'}
            </span>
          </div>
          <div style="display:flex; justify-content:space-between; font-size:0.75rem; color:var(--text-muted); font-family:var(--font-mono); margin-bottom:2px;">
            <span>Resulting Load: ${Math.round(load).toLocaleString()} / ${s.cap.toLocaleString()} req/s</span>
            <span>Resulting Fleet Utilization: ${util.toFixed(1)}%</span>
          </div>
          <div class="progress-bar">
            <div class="progress-fill" style="width: ${Math.min(100, util)}%; background:${isOffline ? 'var(--accent-rose)' : (util > 85 ? 'var(--accent-amber)' : 'var(--accent-emerald)')};"></div>
          </div>
        `;
        serverList.appendChild(item);
      }
    }

    // C. Network Congestion & Link Status
    const congStatus = document.getElementById('inspectorCongestionStatus');
    if (congStatus) {
      const cong = this.currentSnapshot.congestion_spec || 'none';
      if (cong !== 'none') {
        congStatus.innerHTML = `<span class="badge badge-amber"><span class="badge-dot"></span>ACTIVE CONGESTION</span> <span style="font-family:var(--font-mono); color:var(--text-primary); margin-left:6px;">${cong}</span>`;
      } else {
        congStatus.innerHTML = `<span class="badge badge-emerald"><span class="badge-dot"></span>NOMINAL PROPAGATION (0 ms delay)</span>`;
      }
    }
  },

  renderCandidates() {
    if (!this.currentSnapshot) return;

    // Synchronize Region Highlight in SVG Graph Visualizer
    GraphVisualizer.highlightRegion(this.selectedRegion);

    const candidatesMap = this.currentSnapshot.candidates_by_region || {};
    const regionCandidates = candidatesMap[this.selectedRegion] || [];
    const demands = this.currentSnapshot.demands || {};
    const regionDemand = demands[this.selectedRegion] || 0;

    // 1. Render Banner
    const banner = document.getElementById('inspectorRegionBanner');
    if (banner) {
      const edgeRouted = regionCandidates
        .filter(c => !c.is_origin)
        .reduce((sum, c) => sum + (c.flow_allocated || 0), 0);
      const originRouted = regionCandidates
        .filter(c => c.is_origin)
        .reduce((sum, c) => sum + (c.flow_allocated || 0), 0);
      const edgePct = regionDemand > 0 ? ((edgeRouted / regionDemand) * 100).toFixed(1) : 0;
      const originPct = regionDemand > 0 ? ((originRouted / regionDemand) * 100).toFixed(1) : 0;

      banner.innerHTML = `
        <div style="display:flex; align-items:center; gap:12px;">
          <div style="width:34px; height:34px; border-radius:var(--radius-sm); background:rgba(37,99,235,0.12); display:flex; align-items:center; justify-content:center; color:var(--accent-blue); font-weight:700; font-family:var(--font-mono); border:1px solid rgba(37,99,235,0.25);">
            ${this.selectedRegion.substring(0, 2).toUpperCase()}
          </div>
          <div>
            <div style="font-weight:700; font-size:0.95rem; color:var(--text-primary);">${this.selectedRegion} Ingress Traffic Profile</div>
            <div style="font-size:0.72rem; color:var(--text-muted); font-family:var(--font-mono);">Evaluating 4 Edge POP candidates + 1 Origin fallback</div>
          </div>
        </div>
        <div style="display:flex; align-items:center; gap:18px; flex-wrap:wrap;">
          <div>
            <div style="font-size:0.65rem; color:var(--text-muted); text-transform:uppercase;">Regional Demand</div>
            <div style="font-family:var(--font-mono); font-weight:700; font-size:0.92rem; color:var(--accent-blue);">${Math.round(regionDemand).toLocaleString()} req/s</div>
          </div>
          <div>
            <div style="font-size:0.65rem; color:var(--text-muted); text-transform:uppercase;">Edge Fleet Absorption</div>
            <div style="font-family:var(--font-mono); font-weight:700; font-size:0.92rem; color:var(--accent-emerald);">${Math.round(edgeRouted).toLocaleString()} req/s (${edgePct}%)</div>
          </div>
          <div>
            <div style="font-size:0.65rem; color:var(--text-muted); text-transform:uppercase;">Origin DC Spillover</div>
            <div style="font-family:var(--font-mono); font-weight:700; font-size:0.92rem; color:${originRouted > 0 ? 'var(--accent-rose)' : 'var(--text-secondary)'};">${Math.round(originRouted).toLocaleString()} req/s (${originPct}%)</div>
          </div>
        </div>
      `;
    }

    // 2. Render Prominent Decision Callout Box (Explains which server is chosen and why others were rejected)
    this.renderDecisionCallout(regionCandidates, regionDemand);

    // 3. Render Candidates Table Body
    const tbody = document.getElementById('inspectorCandidateTableBody');
    if (!tbody) return;
    tbody.innerHTML = '';

    if (regionCandidates.length === 0) {
      tbody.innerHTML = `<tr><td colspan="7" style="text-align:center; padding:16px; color:var(--text-muted);">No candidate servers found for ${this.selectedRegion}.</td></tr>`;
      return;
    }

    const winners = regionCandidates.filter(c => (c.flow_allocated || 0) > 0).sort((a, b) => b.flow_allocated - a.flow_allocated);
    const primary = winners[0] || regionCandidates[0];

    regionCandidates.forEach(cand => {
      const tr = document.createElement('tr');
      const isWinner = (cand.flow_allocated > 0);
      if (isWinner) {
        tr.style.background = 'rgba(16, 185, 129, 0.08)';
        tr.style.borderLeft = '4px solid var(--accent-emerald)';
      }

      tr.style.cursor = 'pointer';
      tr.setAttribute('title', `Click to inspect and visualize route path to ${cand.server} on graph`);
      tr.addEventListener('click', () => {
        tbody.querySelectorAll('tr').forEach(r => r.classList.remove('selected-candidate-row'));
        tr.classList.add('selected-candidate-row');
        GraphVisualizer.highlightCandidatePath(this.selectedRegion, cand.server, cand);
      });

      // Column 1: Candidate Server & Route Status
      let serverBadge = '';
      if (isWinner) {
        serverBadge = `
          <div style="display:flex; align-items:center; gap:6px; margin-bottom:2px;">
            <span class="badge badge-emerald" style="font-weight:700; font-size:0.68rem; padding:2px 7px;">
              <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" style="margin-right:2px; vertical-align:-1px;"><polyline points="20 6 9 17 4 12"/></svg>
              CHOSEN ROUTE
            </span>
            <span style="font-weight:700; font-size:0.86rem; color:var(--text-primary);">${cand.server}</span>
          </div>
          <div style="font-size:0.75rem; color:var(--accent-emerald); font-weight:700; font-family:var(--font-mono); margin-left:2px;">
            ${Math.round(cand.flow_allocated).toLocaleString()} req/s (${cand.allocation_pct.toFixed(1)}% routed)
          </div>
        `;
      } else if (cand.is_origin) {
        serverBadge = `
          <div style="display:flex; align-items:center; gap:6px; margin-bottom:2px;">
            <span class="badge" style="background:rgba(239,68,68,0.12); color:#f87171; border:1px solid rgba(239,68,68,0.3); font-size:0.65rem; padding:2px 6px;">
              ORIGIN (STANDBY)
            </span>
            <span style="font-weight:600; font-size:0.84rem; color:var(--text-secondary);">${cand.server}</span>
          </div>
          <div style="font-size:0.7rem; color:var(--text-muted); font-family:var(--font-mono); margin-left:2px;">
            ${cand.flow_allocated > 0 ? `Spillover Active: ${Math.round(cand.flow_allocated).toLocaleString()} req/s` : 'Zero Spillover (0 req/s — In Reserve)'}
          </div>
        `;
      } else {
        serverBadge = `
          <div style="display:flex; align-items:center; gap:6px; margin-bottom:2px;">
            <span class="badge" style="background:rgba(255,255,255,0.04); color:var(--text-muted); border:1px solid var(--border-subtle); font-size:0.65rem; padding:2px 6px;">
              ${!cand.server_healthy ? 'OFFLINE' : 'STANDBY'}
            </span>
            <span style="font-weight:600; font-size:0.84rem; color:${cand.server_healthy ? 'var(--text-primary)' : 'var(--text-muted)'};">${cand.server}</span>
          </div>
          <div style="font-size:0.7rem; color:var(--text-muted); font-family:var(--font-mono); margin-left:2px;">
            ${!cand.server_healthy ? 'Hardware Outage' : '0 req/s (Not Selected)'}
          </div>
        `;
      }

      // Column 2: Latency (SLA)
      const congText = cand.link_congestion_ms > 0 ? `<div style="color:var(--accent-rose); font-size:0.68rem; font-family:var(--font-mono);">(+${cand.link_congestion_ms.toFixed(0)}ms cong)</div>` : '';
      const latencyCell = `
        <div style="font-family:var(--font-mono); font-weight:700; font-size:0.82rem; color:${!cand.server_healthy ? 'var(--accent-rose)' : (isWinner ? 'var(--accent-emerald)' : 'var(--text-primary)')};">
          ${!cand.server_healthy ? 'OFFLINE' : `${cand.link_effective_latency_ms.toFixed(1)} ms`}
        </div>
        <div style="font-size:0.68rem; color:var(--text-muted); font-family:var(--font-mono);">Base: ${cand.link_base_latency_ms.toFixed(1)} ms</div>
        ${congText}
      `;

      // Column 3: Transit Link (Flow / Capacity)
      const isUnlimitedBw = cand.link_bandwidth_capacity > 90000;
      const capText = isUnlimitedBw ? '∞ (Unlimited)' : `${Math.round(cand.link_bandwidth_capacity).toLocaleString()} req/s`;
      let flowText = '';
      let remText = '';
      if (isUnlimitedBw) {
        flowText = cand.flow_allocated > 0
          ? `<span style="color:var(--accent-rose); font-weight:700;">Flow: ${Math.round(cand.flow_allocated).toLocaleString()} req/s</span>`
          : `<span style="color:var(--text-muted);">Flow: 0 req/s routed</span>`;
        remText = `<span style="color:var(--text-muted);">Unlimited fallback headroom</span>`;
      } else {
        flowText = cand.flow_allocated > 0
          ? `<span style="color:var(--accent-blue); font-weight:700;">Flow: ${Math.round(cand.flow_allocated).toLocaleString()} req/s (${cand.link_utilization_pct.toFixed(0)}% link load)</span>`
          : `<span style="color:var(--text-muted);">Flow: 0 req/s routed (0% link load)</span>`;
        remText = cand.flow_allocated > 0
          ? `<span style="color:var(--accent-emerald);">Free: ${Math.round(cand.link_remaining_bandwidth).toLocaleString()} req/s available</span>`
          : `<span style="color:var(--text-muted);">Free: ${Math.round(cand.link_bandwidth_capacity).toLocaleString()} req/s (100% available)</span>`;
      }

      const linkCell = `
        <div style="font-family:var(--font-mono); font-size:0.8rem; font-weight:700; color:var(--text-primary);">
          Cap: ${capText}
        </div>
        <div style="font-size:0.72rem; font-family:var(--font-mono); margin-top:2px;">
          ${flowText}
        </div>
        <div style="font-size:0.68rem; font-family:var(--font-mono);">
          ${remText}
        </div>
      `;

      // Column 4: Fleet Load & Cap (Clear separation of existing background load, new allocation, and resulting fleet utilization)
      const existingLoad = Math.round(cand.server_existing_load || 0);
      const newAlloc = Math.round(cand.flow_allocated || 0);
      const totalCap = Math.round(cand.server_total_capacity || 0);
      const resultingLoad = existingLoad + newAlloc;
      const resultingUtil = totalCap > 0 ? (resultingLoad / totalCap) * 100 : 0;

      const fleetLoadCell = cand.is_origin ? `
        <div style="font-family:var(--font-mono); font-size:0.76rem; color:var(--text-muted);">Unlimited Cap</div>
        <div style="font-size:0.68rem; color:var(--text-muted);">Fallback Tier</div>
      ` : `
        <div style="font-family:var(--font-mono); font-size:0.76rem; color:var(--text-primary); font-weight:600;">
          ${resultingLoad.toLocaleString()} / ${totalCap.toLocaleString()} req/s
        </div>
        <div style="font-size:0.68rem; color:var(--text-secondary); margin-top:1px;">
          Pre: ${existingLoad.toLocaleString()} | +New: <span style="color:${newAlloc > 0 ? 'var(--accent-emerald)' : 'var(--text-muted)'}; font-weight:600;">${newAlloc.toLocaleString()}</span>
        </div>
        <div style="font-size:0.68rem; color:${resultingUtil > 80 ? 'var(--accent-amber)' : 'var(--accent-emerald)'}; font-family:var(--font-mono); font-weight:600; margin-top:1px;">
          Resulting Util: ${resultingUtil.toFixed(1)}%
        </div>
      `;

      // Column 5: Cache Hit
      const cacheCell = `
        <div style="font-family:var(--font-mono); font-weight:700; font-size:0.82rem; color:${cand.cache_hit_ratio >= 0.8 ? 'var(--accent-blue)' : 'var(--text-secondary)'};">
          ${cand.cache_hit_ratio > 0 ? `${(cand.cache_hit_ratio * 100).toFixed(0)}%` : '0%'}
        </div>
      `;

      // Column 6: Base Route Cost (pts/req)
      const formulaRaw = (cand.cost_formula && cand.cost_formula.formula_string) || `C = ${cand.cost_formula?.unit_cost || 0}`;
      const formulaStr = formulaRaw.replace(/\$/g, '');
      const costCell = `
        <div style="font-family:var(--font-mono); font-weight:700; font-size:0.84rem; color:${isWinner ? 'var(--accent-emerald)' : 'var(--accent-blue)'};">
          ${cand.cost_formula?.unit_cost?.toFixed(2) || '0.00'} pts/req
        </div>
        <div class="formula-display-pill" style="font-size:0.64rem; max-width:140px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;" title="${formulaStr}">
          ${formulaStr}
        </div>
        <div style="font-size:0.62rem; color:var(--text-muted); margin-top:1px;">Base Route Cost</div>
      `;

      // Column 7: Algorithm Decision & Reason
      let decisionReason = '';
      if (!cand.server_healthy) {
        decisionReason = `<span class="badge badge-rose" style="font-size:0.65rem; font-weight:700; white-space:nowrap;">EXCLUDED</span> <div style="font-size:0.72rem; color:#f87171; margin-top:2px; line-height:1.3;">Offline: hardware outage.</div>`;
      } else if (isWinner) {
        decisionReason = `<span class="badge badge-emerald" style="font-size:0.65rem; font-weight:700; white-space:nowrap;">SELECTED</span> <div style="font-size:0.72rem; color:var(--accent-emerald); font-weight:600; margin-top:2px; line-height:1.3;">Global min-cost (${cand.cost_formula?.unit_cost?.toFixed(2)} pts/req) & lowest latency (${cand.link_effective_latency_ms.toFixed(1)}ms).</div>`;
      } else if (cand.is_origin) {
        decisionReason = `<span class="badge badge-purple" style="font-size:0.65rem; font-weight:700; white-space:nowrap;">IN RESERVE</span> <div style="font-size:0.72rem; color:var(--text-muted); margin-top:2px; line-height:1.3;">Zero spillover: edge POP capacity sufficient.</div>`;
      } else {
        const costDiff = (cand.cost_formula?.unit_cost || 0) - (primary.cost_formula?.unit_cost || 0);
        const latDiff = cand.link_effective_latency_ms - (primary.link_effective_latency_ms || 0);
        decisionReason = `<span class="badge badge-outline" style="font-size:0.65rem; color:var(--text-muted); font-weight:600; white-space:nowrap;">STANDBY</span> <div style="font-size:0.72rem; color:var(--text-muted); margin-top:2px; line-height:1.3;">Suboptimal: +${latDiff > 0 ? latDiff.toFixed(1) : 0}ms lat, +${costDiff > 0 ? costDiff.toFixed(2) : '0.00'} pts/req.</div>`;
      }

      tr.innerHTML = `
        <td style="min-width:130px;">${serverBadge}</td>
        <td style="min-width:70px;">${latencyCell}</td>
        <td style="min-width:115px;">${linkCell}</td>
        <td style="min-width:125px;">${fleetLoadCell}</td>
        <td style="min-width:55px;">${cacheCell}</td>
        <td style="min-width:95px;">${costCell}</td>
        <td style="min-width:150px; white-space:normal; line-height:1.35; word-break:break-word;">${decisionReason}</td>
      `;

      tbody.appendChild(tr);
    });

    // Auto-select and visualize primary winning candidate on the graph
    const firstRow = tbody.querySelector('tr');
    if (firstRow) {
      firstRow.classList.add('selected-candidate-row');
      GraphVisualizer.highlightCandidatePath(this.selectedRegion, primary.server, primary);
    }

    // 4. Render In-Depth Decision Synthesis: Mathematical Proof & CDN System Flow
    this.renderDecisionSynthesis(regionCandidates, regionDemand);
  },

  renderDecisionCallout(regionCandidates, regionDemand) {
    const callout = document.getElementById('inspectorDecisionCallout');
    if (!callout) return;

    if (!regionCandidates || regionCandidates.length === 0) {
      callout.innerHTML = '';
      return;
    }

    const winners = regionCandidates.filter(c => (c.flow_allocated || 0) > 0).sort((a, b) => b.flow_allocated - a.flow_allocated);
    const nonWinners = regionCandidates.filter(c => (c.flow_allocated || 0) === 0);
    const primary = winners[0] || regionCandidates[0];
    const isMultiPop = winners.length > 1;
    const originCand = regionCandidates.find(c => c.is_origin);
    const originRouted = originCand ? (originCand.flow_allocated || 0) : 0;
    const originPct = regionDemand > 0 ? ((originRouted / regionDemand) * 100).toFixed(1) : '0.0';
    const strategy = this.currentSnapshot?.strategy || 'Min-Cost Max-Flow';
    const primaryCost = primary.cost_formula?.unit_cost || 0;
    const primaryLat = primary.link_effective_latency_ms || 0;
    const primaryCache = ((primary.cache_hit_ratio || 0) * 100).toFixed(0);

    // Build alternate candidates rejection breakdown (only for nodes with 0 flow)
    const altBreakdownHtml = nonWinners.map(cand => {
      if (!cand.server_healthy) {
        return `
          <div style="margin-bottom:5px; display:flex; align-items:flex-start; gap:8px;">
            <span class="badge badge-rose" style="font-size:0.65rem; padding:1px 6px; flex-shrink:0;">OFFLINE</span>
            <div>
              <strong style="color:var(--text-primary);">${cand.server}:</strong>
              <span style="color:#f87171;">Excluded from routing due to active hardware outage.</span>
            </div>
          </div>
        `;
      }
      if (cand.is_origin) {
        if (originRouted > 0) {
          return `
            <div style="margin-bottom:5px; display:flex; align-items:flex-start; gap:8px;">
              <span class="badge badge-amber" style="font-size:0.65rem; padding:1px 6px; flex-shrink:0;">SPILLOVER</span>
              <div>
                <strong style="color:var(--text-primary);">${cand.server}:</strong>
                <span style="color:var(--accent-amber);">Active overflow handling: ${Math.round(originRouted).toLocaleString()} req/s (${originPct}%) routed to central origin because edge POP capacity was saturated.</span>
              </div>
            </div>
          `;
        } else {
          return `
            <div style="margin-bottom:5px; display:flex; align-items:flex-start; gap:8px;">
              <span class="badge badge-purple" style="font-size:0.65rem; padding:1px 6px; flex-shrink:0;">NOT USED</span>
              <div>
                <strong style="color:var(--text-primary);">${cand.server}:</strong>
                <span style="color:var(--text-secondary);">Zero spillover (0 req/s — Standby Reserve). High penalty cost score (177.50 pts/req, 100.0 ms) successfully avoided because edge POP had sufficient capacity.</span>
              </div>
            </div>
          `;
        }
      }

      const candExisting = Math.round(cand.server_existing_load || 0);
      const candNewAlloc = Math.round(cand.flow_allocated || 0);
      const candTotalCap = Math.round(cand.server_total_capacity || 0);
      const candResulting = candExisting + candNewAlloc;
      const candResultingUtil = candTotalCap > 0 ? (candResulting / candTotalCap) * 100 : 0;

      const latDiff = cand.link_effective_latency_ms - primaryLat;
      const costDiff = (cand.cost_formula?.unit_cost || 0) - primaryCost;
      const isCongested = cand.link_congestion_ms > 0;
      return `
        <div style="margin-bottom:5px; display:flex; align-items:flex-start; gap:8px;">
          <span class="badge badge-outline" style="font-size:0.65rem; padding:1px 6px; flex-shrink:0; color:var(--text-muted);">STANDBY</span>
          <div>
            <strong style="color:var(--text-primary);">${cand.server}:</strong>
            <span style="color:var(--text-secondary);">
              Eligible (Transit Link Cap: ${Math.round(cand.link_bandwidth_capacity).toLocaleString()} req/s, Resulting Fleet Utilization: ${candResultingUtil.toFixed(1)}% [${candResulting.toLocaleString()} / ${candTotalCap.toLocaleString()} req/s]), but rejected as suboptimal due to
              <strong style="color:var(--text-primary);">+${latDiff > 0 ? latDiff.toFixed(1) : 0} ms</strong> latency penalty and
              <strong style="color:var(--accent-blue);">+${costDiff > 0 ? costDiff.toFixed(2) : '0.00'} pts/req</strong> higher Base Route Cost (${cand.cost_formula?.unit_cost?.toFixed(2)} pts vs ${primaryCost.toFixed(2)} pts).
              ${isCongested ? `<span style="color:var(--accent-rose);">[Link Congested: +${cand.link_congestion_ms.toFixed(0)}ms delay]</span>` : ''}
            </span>
          </div>
        </div>
      `;
    }).join('');

    // Dynamic header and narrative based on single vs multi-pop split
    let headerRouteText = '';
    let headerFlowText = '';
    let whyChosenNarrative = '';

    if (isMultiPop) {
      const routesStr = winners.map(w => `<span style="color:var(--accent-emerald);">${w.server} (${w.allocation_pct.toFixed(0)}%)</span>`).join(' + ');
      headerRouteText = `${this.selectedRegion} Ingress &rarr; ${routesStr}`;
      headerFlowText = `${Math.round(regionDemand).toLocaleString()} req/s (Balanced across ${winners.length} Edge POPs)`;

      const breakdownDetails = winners.map(w => `<strong>${w.server}</strong> received ${Math.round(w.flow_allocated).toLocaleString()} req/s (${w.allocation_pct.toFixed(1)}%, Cost Score: ${w.cost_formula?.unit_cost?.toFixed(2)} pts/req)`).join(' and ');
      whyChosenNarrative = `
        Traffic was dynamically divided across multiple edge nodes: ${breakdownDetails}.
        <strong>Min-Cost Max-Flow Dijkstra with Johnson Potentials</strong> computed that after saturating ${primary.server}'s lowest-cost load tier, routing the remaining volume to the next closest POP minimizes overall fleet latency and cost without incurring queue delay or congestion.
      `;
    } else {
      headerRouteText = `${this.selectedRegion} Ingress &rarr; <span style="color:var(--accent-emerald);">${primary.server}</span>`;
      headerFlowText = `${Math.round(primary.flow_allocated).toLocaleString()} req/s (${primary.allocation_pct.toFixed(1)}% of Regional Demand)`;
      whyChosenNarrative = `
        Selected as the single global mathematical optimum because it minimizes unit routing cost score <code>C = αL + βB + (1-H)M</code> (${primaryCost.toFixed(2)} pts/req) while providing minimal propagation delay (${primaryLat.toFixed(1)} ms) and high edge cache hit ratio (${primaryCache}%). The dedicated transit link has ${Math.round(primary.link_bandwidth_capacity).toLocaleString()} req/s capacity with ${Math.round(primary.link_remaining_bandwidth).toLocaleString()} req/s remaining headroom, ensuring zero congestion packet loss.
      `;
    }

    callout.innerHTML = `
      <div style="background: rgba(15, 23, 42, 0.95); border: 1px solid rgba(16, 185, 129, 0.35); border-left: 5px solid var(--accent-emerald); border-radius: var(--radius-sm); padding: 14px 18px; box-shadow: var(--shadow-md);">
        <!-- Callout Header -->
        <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:12px; margin-bottom:12px; padding-bottom:10px; border-bottom:1px solid rgba(255,255,255,0.08);">
          <div style="display:flex; align-items:center; gap:10px;">
            <span class="badge badge-emerald" style="font-size:0.75rem; font-weight:700; padding:3px 9px;">
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" style="margin-right:4px; vertical-align:-1px;"><polyline points="20 6 9 17 4 12"/></svg>
              ${isMultiPop ? 'OPTIMAL MULTI-POP ROUTE' : 'OPTIMAL ROUTE SELECTED'}
            </span>
            <span style="font-size:1.05rem; font-weight:700; color:var(--text-primary);">
              ${headerRouteText}
            </span>
          </div>
          <div style="font-family:var(--font-mono); font-size:0.88rem; font-weight:700; color:var(--accent-emerald);">
            ${headerFlowText}
          </div>
        </div>

        <!-- 4-Stat Comparison Tiles -->
        <div style="display:grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap:10px; margin-bottom:12px;">
          <div style="background:rgba(255,255,255,0.025); border:1px solid var(--border-subtle); border-radius:4px; padding:8px 12px;">
            <div style="font-size:0.65rem; color:var(--text-muted); text-transform:uppercase; font-weight:600;">Central Origin Status</div>
            <div style="font-family:var(--font-mono); font-weight:700; font-size:0.85rem; color:${originRouted > 0 ? 'var(--accent-amber)' : 'var(--accent-emerald)'}; margin-top:2px;">
              ${originRouted > 0 ? `SPILLOVER: ${Math.round(originRouted).toLocaleString()} req/s (${originPct}%)` : `ORIGIN NOT USED (0 req/s — In Reserve)`}
            </div>
          </div>
          <div style="background:rgba(255,255,255,0.025); border:1px solid var(--border-subtle); border-radius:4px; padding:8px 12px;">
            <div style="font-size:0.65rem; color:var(--text-muted); text-transform:uppercase; font-weight:600;">Base Route Cost</div>
            <div style="font-family:var(--font-mono); font-weight:700; font-size:0.85rem; color:var(--accent-blue); margin-top:2px;">
              ${primaryCost.toFixed(2)} pts/req <span style="font-size:0.7rem; color:var(--text-muted);">(Saves ${(177.50 - primaryCost).toFixed(2)} pts vs Origin)</span>
            </div>
          </div>
          <div style="background:rgba(255,255,255,0.025); border:1px solid var(--border-subtle); border-radius:4px; padding:8px 12px;">
            <div style="font-size:0.65rem; color:var(--text-muted); text-transform:uppercase; font-weight:600;">Latency SLA</div>
            <div style="font-family:var(--font-mono); font-weight:700; font-size:0.85rem; color:var(--accent-emerald); margin-top:2px;">
              ${primaryLat.toFixed(1)} ms <span style="font-size:0.7rem; color:var(--text-muted);">(${(100.0 - primaryLat).toFixed(1)} ms faster than Origin)</span>
            </div>
          </div>
          <div style="background:rgba(255,255,255,0.025); border:1px solid var(--border-subtle); border-radius:4px; padding:8px 12px;">
            <div style="font-size:0.65rem; color:var(--text-muted); text-transform:uppercase; font-weight:600;">Link Bandwidth Headroom</div>
            <div style="font-family:var(--font-mono); font-weight:700; font-size:0.85rem; color:var(--text-primary); margin-top:2px;">
              ${Math.round(primary.link_remaining_bandwidth).toLocaleString()} req/s free <span style="font-size:0.7rem; color:var(--accent-emerald);">(${(100 - primary.link_utilization_pct).toFixed(0)}% available)</span>
            </div>
          </div>
        </div>

        <!-- Explanatory Narrative: Why Chosen vs Why Rejected -->
        <div style="background:rgba(255,255,255,0.02); border:1px solid var(--border-subtle); border-radius:4px; padding:10px 14px; font-size:0.76rem; line-height:1.5;">
          <div style="margin-bottom:8px;">
            <div style="font-weight:700; color:var(--accent-emerald); margin-bottom:3px; display:flex; align-items:center; gap:6px;">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="20 6 9 17 4 12"/></svg>
              Why Chosen by ${strategy}:
            </div>
            <div style="color:var(--text-secondary); margin-left:20px;">
              ${whyChosenNarrative}
            </div>
          </div>

          <div>
            <div style="font-weight:700; color:var(--text-muted); margin-bottom:4px; display:flex; align-items:center; gap:6px;">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><line x1="15" y1="9" x2="9" y2="15"/><line x1="9" y1="9" x2="15" y2="15"/></svg>
              Why Alternate Candidates Were Not Chosen:
            </div>
            <div style="color:var(--text-muted); margin-left:20px;">
              ${altBreakdownHtml}
            </div>
          </div>
        </div>
      </div>
    `;
  },

  renderDecisionSynthesis(candidates, regionDemand) {
    const container = document.getElementById('inspectorDecisionSynthesis');
    if (!container) return;

    if (!candidates || candidates.length === 0) {
      container.innerHTML = '';
      return;
    }

    const winners = candidates.filter(c => (c.flow_allocated || 0) > 0).sort((a, b) => b.flow_allocated - a.flow_allocated);
    const nonWinners = candidates.filter(c => (c.flow_allocated || 0) === 0);
    const primary = winners[0] || candidates[0];
    const strategy = this.currentSnapshot?.strategy || 'Min-Cost Max-Flow';
    const isMCMF = strategy.toLowerCase().includes('mcmf') || strategy.toLowerCase().includes('min-cost');
    const isNearest = strategy.toLowerCase().includes('nearest');
    const isRR = strategy.toLowerCase().includes('round');
    const isGreedy = strategy.toLowerCase().includes('greedy');

    const primaryCost = primary.cost_formula?.unit_cost || 0;
    const primaryLat = primary.link_effective_latency_ms || 0;
    const primaryCache = ((primary.cache_hit_ratio || 0) * 100).toFixed(0);

    // Compute alternative averages & minimums for comparison
    const eligibleAlts = nonWinners.filter(c => c.server_healthy && !c.is_origin);
    const lowestAltCost = eligibleAlts.length > 0 ? Math.min(...eligibleAlts.map(c => c.cost_formula?.unit_cost || 999)) : null;
    const lowestAltLat = eligibleAlts.length > 0 ? Math.min(...eligibleAlts.map(c => c.link_effective_latency_ms || 999)) : null;

    // Build Card 1: Real CDN System Flow & Operational Rationale
    const systemCardHtml = `
      <div class="synthesis-card card-system">
        <div class="synthesis-header">
          <div class="synthesis-title">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="var(--accent-emerald)" stroke-width="2"><rect x="2" y="2" width="20" height="8" rx="2"/><rect x="2" y="14" width="20" height="8" rx="2"/><line x1="6" y1="6" x2="6.01" y2="6"/><line x1="6" y1="18" x2="6.01" y2="18"/></svg>
            CDN Operational & Infrastructure Rationale
          </div>
          <span class="factor-tag tag-emerald">System Operations</span>
        </div>

        <div class="factor-item">
          <span class="factor-tag tag-emerald">Ingress Demand</span>
          <div>
            <strong>${this.selectedRegion}</strong> received <span style="font-family:var(--font-mono); color:var(--accent-blue);">${Math.round(regionDemand).toLocaleString()} req/s</span>.
            Traffic dispatched to <strong>${primary.server}</strong> (${Math.round(primary.flow_allocated || 0).toLocaleString()} req/s, ${primary.allocation_pct.toFixed(1)}% share) to achieve maximum edge termination.
          </div>
        </div>

        <div class="factor-item">
          <span class="factor-tag tag-emerald">Proximity SLA</span>
          <div>
            Direct fiber hop provides <span style="font-family:var(--font-mono); color:var(--accent-emerald);">${primaryLat.toFixed(1)} ms</span> latency.
            ${lowestAltLat ? `Avoids sub-optimal inter-city cross-transit (next closest available POP is ${lowestAltLat.toFixed(1)} ms, a +${(lowestAltLat - primaryLat).toFixed(1)} ms penalty).` : 'No alternate edge POPs available.'}
          </div>
        </div>

        <div class="factor-item">
          <span class="factor-tag tag-emerald">Link Capacity</span>
          <div>
            Allocated <span style="font-family:var(--font-mono); font-weight:700;">${Math.round(primary.flow_allocated || primary.link_allocated_flow || 0).toLocaleString()} req/s</span> on a <span style="font-family:var(--font-mono);">${primary.link_bandwidth_capacity > 90000 ? '∞ (Unlimited)' : `${Math.round(primary.link_bandwidth_capacity).toLocaleString()} req/s`}</span> link (${(primary.link_utilization_pct || 0).toFixed(0)}% link util).
            <span style="color:var(--text-secondary);">Leaves <span style="font-family:var(--font-mono);">${primary.link_remaining_bandwidth > 90000 ? '∞' : `${Math.round(primary.link_remaining_bandwidth || Math.max(0, primary.link_bandwidth_capacity - (primary.flow_allocated || 0))).toLocaleString()} req/s`}</span> headroom for sudden burst spikes.</span>
          </div>
        </div>

        <div class="factor-item">
          <span class="factor-tag tag-emerald">Edge Cache</span>
          <div>
            <span style="font-family:var(--font-mono); color:var(--accent-blue); font-weight:700;">${primaryCache}%</span> cache hit ratio absorbs the majority of static content locally, preventing costly backhaul round-trips to the central origin data center.
          </div>
        </div>

        <div class="factor-item">
          <span class="factor-tag tag-emerald">Fleet Load</span>
          <div>
            <strong>${primary.server}</strong> operates at <span style="font-family:var(--font-mono); font-weight:700; color:var(--accent-emerald);">${((Math.round(primary.server_existing_load || 0) + Math.round(primary.flow_allocated || 0)) / Math.max(1, Math.round(primary.server_total_capacity || 1)) * 100).toFixed(1)}%</span> Resulting Fleet Utilization (<span style="font-family:var(--font-mono); font-weight:700;">${(Math.round(primary.server_existing_load || 0) + Math.round(primary.flow_allocated || 0)).toLocaleString()} / ${Math.round(primary.server_total_capacity || 0).toLocaleString()} req/s</span> Resulting Load, including ${Math.round(primary.server_existing_load || 0).toLocaleString()} req/s Pre-existing Load + ${Math.round(primary.flow_allocated || 0).toLocaleString()} req/s New Allocation), well beneath saturation thresholds to prevent tail-latency spikes.
          </div>
        </div>
      </div>
    `;

    // Build Card 2: Mathematical Proof & Algorithmic Formulation
    let mathAlgoDetails = '';
    if (isMCMF) {
      mathAlgoDetails = `
        <div class="factor-item">
          <span class="factor-tag tag-blue">Optimization Goal</span>
          <div>
            Linear Program objective: <span style="font-family:var(--font-mono); color:var(--accent-blue);">min &Sigma; c(u,v) &middot; f(u,v)</span> subject to capacity constraints <span style="font-family:var(--font-mono);">0 &le; f(u,v) &le; u(u,v)</span> and flow conservation <span style="font-family:var(--font-mono);">&Sigma; f_in - &Sigma; f_out = b(v)</span>.
          </div>
        </div>
        <div class="factor-item">
          <span class="factor-tag tag-blue">Cost Function</span>
          <div>
            Multi-factor cost formula: <span style="font-family:var(--font-mono); color:var(--accent-blue);">C = &alpha;&middot;L + &beta;&middot;B + (1 - H)&middot;M</span> with &alpha;=1.0, &beta;=1.5, M=20.0.<br>
            Selected route unit cost: <span style="font-family:var(--font-mono); font-weight:700; color:var(--accent-emerald);">${primaryCost.toFixed(2)} pts/req</span>.
            ${lowestAltCost ? `Closest alternative costs <span style="font-family:var(--font-mono);">${lowestAltCost.toFixed(2)} pts/req</span> (&Delta;C = +${(lowestAltCost - primaryCost).toFixed(2)} pts/req premium).` : ''}
          </div>
        </div>
        <div class="factor-item">
          <span class="factor-tag tag-blue">Johnson Dual Potentials</span>
          <div>
            Dual potentials <span style="font-family:var(--font-mono);">&pi;(v)</span> maintain non-negative reduced costs <span style="font-family:var(--font-mono); color:var(--accent-blue);">c<sup>&pi;</sup>(u,v) = c(u,v) + &pi;(u) - &pi;(v) &ge; 0</span>, enabling optimal successive shortest path augmentations via Dijkstra in <span style="font-family:var(--font-mono);">O(E log V)</span>.
          </div>
        </div>
        <div class="factor-item">
          <span class="factor-tag tag-blue">Augmenting Flow</span>
          <div>
            Pushed bottleneck flow <span style="font-family:var(--font-mono); color:var(--accent-emerald);">&Delta;f = min<sub>e&isin;P</sub> c<sub>f</sub>(e) = ${Math.round(primary.flow_allocated || 0).toLocaleString()} req/s</span> along residual path <span style="font-family:var(--font-mono); font-size:0.75rem;">S &rarr; ${this.selectedRegion} &rarr; ${primary.server} &rarr; T</span>.
          </div>
        </div>
      `;
    } else if (isNearest) {
      mathAlgoDetails = `
        <div class="factor-item">
          <span class="factor-tag tag-blue">Decision Rule</span>
          <div>
            Greedy Min-Latency rule: <span style="font-family:var(--font-mono); color:var(--accent-blue);">argmin<sub>s &isin; S_healthy</sub> L(region, s)</span>.
            Selected <strong>${primary.server}</strong> with strictly lowest transmission latency <span style="font-family:var(--font-mono); font-weight:700; color:var(--accent-emerald);">${primaryLat.toFixed(1)} ms</span>.
          </div>
        </div>
        <div class="factor-item">
          <span class="factor-tag tag-blue">Latency Comparison</span>
          <div>
            ${eligibleAlts.map(a => `<span style="font-family:var(--font-mono); font-size:0.75rem; margin-right:8px;">${a.server.replace(' Server', '')}: ${a.link_effective_latency_ms.toFixed(1)}ms (+${(a.link_effective_latency_ms - primaryLat).toFixed(1)}ms)</span>`).join('')}
          </div>
        </div>
        <div class="factor-item">
          <span class="factor-tag tag-blue">Algorithmic Tradeoff</span>
          <div>
            Does not account for link bandwidth pricing or cache miss multipliers; minimizes pure geographical delay.
          </div>
        </div>
      `;
    } else if (isRR) {
      mathAlgoDetails = `
        <div class="factor-item">
          <span class="factor-tag tag-blue">Decision Rule</span>
          <div>
            Cyclic Round Robin index: <span style="font-family:var(--font-mono); color:var(--accent-blue);">Server_idx = (tick + region_offset) mod K</span>.
            Dispatches traffic in alternating rounds across healthy edge nodes to balance request counts symmetrically.
          </div>
        </div>
        <div class="factor-item">
          <span class="factor-tag tag-blue">Cost / Latency Agnostic</span>
          <div>
            No cost minimization or latency optimization performed; assigns identical unit weights irrespective of link distance or cache efficiency.
          </div>
        </div>
      `;
    } else { // Greedy Cost
      mathAlgoDetails = `
        <div class="factor-item">
          <span class="factor-tag tag-blue">Decision Rule</span>
          <div>
            Greedy Cost Minimization: <span style="font-family:var(--font-mono); color:var(--accent-blue);">argmin<sub>s &isin; S_available</sub> C(s)</span>.
            Sequentially exhausts the lowest unit cost server (<span style="font-family:var(--font-mono); color:var(--accent-emerald);">${primaryCost.toFixed(2)} pts/req</span>) up to capacity before overflowing to secondary servers.
          </div>
        </div>
        <div class="factor-item">
          <span class="factor-tag tag-blue">Algorithmic Limitation</span>
          <div>
            Lacks global max-flow coordinate awareness; can lead to myopic decisions where low-cost capacity is exhausted before high-priority regional flows arrive.
          </div>
        </div>
      `;
    }

    const mathCardHtml = `
      <div class="synthesis-card card-math">
        <div class="synthesis-header">
          <div class="synthesis-title">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="var(--accent-blue)" stroke-width="2"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/></svg>
            Mathematical Formulation & Algorithm Proof (${strategy})
          </div>
          <span class="factor-tag tag-blue">Algorithmic Proof</span>
        </div>
        ${mathAlgoDetails}
      </div>
    `;

    // Build Card 3: Alternative Route Differential Analysis
    let altCardsHtml = '';
    candidates.forEach(cand => {
      const isCandWinner = (cand.flow_allocated || 0) > 0;
      const isCandPrimary = (cand === primary || cand.server === primary.server);
      const cCost = cand.cost_formula?.unit_cost || 0;
      const cLat = cand.link_effective_latency_ms || 0;
      const deltaCost = cCost - primaryCost;
      const deltaLat = cLat - primaryLat;

      let tagClass = 'tag-emerald';
      let statusTag = 'OPTIMAL ROUTE';
      let reasonText = `Selected as optimal primary route carrying ${Math.round(cand.flow_allocated || 0).toLocaleString()} req/s (${(cand.allocation_pct || 100).toFixed(1)}%). Global minimum cost score.`;

      if (isCandPrimary) {
        tagClass = 'tag-emerald';
        statusTag = 'OPTIMAL ROUTE';
        reasonText = `Selected as optimal primary route carrying ${Math.round(cand.flow_allocated || 0).toLocaleString()} req/s (${(cand.allocation_pct || 100).toFixed(1)}%). Global minimum cost score.`;
      } else if (isCandWinner) {
        tagClass = 'tag-blue';
        statusTag = 'SECONDARY ROUTE';
        reasonText = `Absorbs overflow spillover of ${Math.round(cand.flow_allocated).toLocaleString()} req/s after primary saturation.`;
      } else if (!cand.server_healthy) {
        tagClass = 'tag-rose';
        statusTag = 'OUTAGE EXCLUDED';
        reasonText = 'Server is offline due to injected hardware/link failure; zero capacity available in graph.';
      } else if (cand.is_origin) {
        tagClass = 'tag-purple';
        statusTag = 'ORIGIN FALLBACK';
        reasonText = (cand.flow_allocated || 0) > 0
          ? `Emergency fallback activated: carrying ${Math.round(cand.flow_allocated).toLocaleString()} req/s at penalty rate (${cCost.toFixed(2)} pts/req).`
          : `Avoided: Origin carries an extreme cost penalty (${cCost.toFixed(2)} pts vs ${primaryCost.toFixed(2)} pts, a +${deltaCost.toFixed(2)} pts surcharge).`;
      } else if (cand.eligibility && cand.eligibility.includes('CAPACITY')) {
        tagClass = 'tag-amber';
        statusTag = 'SATURATED';
        reasonText = `Server load at capacity limit (${Math.round(cand.server_existing_load || 0)} / ${Math.round(cand.server_total_capacity || 0)} req/s); residual capacity is 0.`;
      } else {
        tagClass = 'tag-amber';
        statusTag = 'STANDBY';
        reasonText = `Sub-optimal: &Delta;C = +${deltaCost > 0 ? deltaCost.toFixed(2) : '0.00'} pts/req, &Delta;L = +${deltaLat > 0 ? deltaLat.toFixed(1) : '0.0'}ms latency penalty compared to ${primary.server}.`;
      }

      altCardsHtml += `
        <div class="alt-card ${isCandWinner ? 'is-winner' : ''}">
          <div class="alt-card-header">
            <span style="font-weight:700; font-size:0.82rem; color:var(--text-primary);">${cand.server}</span>
            <span class="factor-tag ${tagClass}">${statusTag}</span>
          </div>
          <div style="font-size:0.72rem; color:var(--text-secondary); margin-bottom:6px; line-height:1.4;">
            ${reasonText}
          </div>
          <div style="display:flex; justify-content:space-between; font-size:0.7rem; font-family:var(--font-mono); color:var(--text-muted); border-top:1px solid rgba(255,255,255,0.05); padding-top:4px;">
            <span>Latency: <strong style="color:var(--text-primary);">${cLat.toFixed(1)}ms</strong></span>
            <span>Cost: <strong style="color:var(--accent-blue);">${cCost.toFixed(2)} pts</strong></span>
            <span>Cache: <strong style="color:var(--accent-emerald);">${((cand.cache_hit_ratio || 0) * 100).toFixed(0)}%</strong></span>
          </div>
        </div>
      `;
    });

    const alternativesCardHtml = `
      <div class="synthesis-card card-alternatives">
        <div class="synthesis-header">
          <div class="synthesis-title">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="var(--accent-amber)" stroke-width="2"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>
            Alternative Edge Candidate Differential Analysis (Why nodes were accepted or rejected)
          </div>
          <span class="factor-tag tag-amber">4 Edge POPs + 1 Origin Evaluated</span>
        </div>
        <div style="font-size:0.78rem; color:var(--text-secondary); margin-bottom:8px;">
          For <strong style="color:var(--text-primary);">${this.selectedRegion}</strong> ingress traffic (${Math.round(regionDemand).toLocaleString()} req/s), every network route was evaluated against latency, link capacity, server compute limits, and cache hit metrics:
        </div>
        <div class="alt-grid">
          ${altCardsHtml}
        </div>
      </div>
    `;

    container.innerHTML = `
      ${systemCardHtml}
      ${mathCardHtml}
      ${alternativesCardHtml}
    `;
  },

  renderTimeline() {
    const list = document.getElementById('inspectorStepsList');
    if (!list) return;

    list.innerHTML = '';
    const steps = (this.currentTrace && this.currentTrace.steps) || [];

    if (steps.length === 0) {
      list.innerHTML = '<div style="padding:16px; color:var(--text-muted); text-align:center;">No execution steps recorded.</div>';
      return;
    }

    steps.forEach((step, idx) => {
      const item = document.createElement('div');
      item.className = `inspector-step-item ${idx === this.currentStepIndex ? 'active' : ''}`;
      item.setAttribute('data-index', idx);

      let badgeStyle = '';
      let badgeLabel = step.phase;
      let valPreview = '';

      if (step.phase.includes('INIT')) {
        badgeStyle = 'background:rgba(0,217,255,0.12); color:#00D9FF; border:1px solid rgba(0,217,255,0.3);';
        valPreview = `|V|=${step.details?.total_nodes || 12}`;
      } else if (step.phase.includes('SEARCH')) {
        badgeStyle = 'background:rgba(59,130,246,0.15); color:#60a5fa; border:1px solid rgba(59,130,246,0.3);';
        const d = step.details?.reduced_distance_sink || step.details?.path_reduced_distance || step.details?.dist_sink || step.details?.min_dist_to_sink;
        valPreview = (d != null && d !== '') ? `d=${d} pts` : 'Shortest path found';
      } else if (step.phase.includes('AUGMENT') || step.phase.includes('ASSIGN')) {
        badgeStyle = 'background:rgba(16,185,129,0.15); color:#34d399; border:1px solid rgba(16,185,129,0.3);';
        const b = step.bottleneckFlow || step.details?.bottleneck_capacity || 0;
        valPreview = `+${typeof b === 'number' ? b.toLocaleString() : b} req/s`;
      } else if (step.phase.includes('POTENTIAL') || step.phase.includes('EVALUATION')) {
        badgeStyle = 'background:rgba(167,139,250,0.15); color:#c084fc; border:1px solid rgba(167,139,250,0.3);';
        const shiftsCount = step.potentialShifts ? step.potentialShifts.filter(s => s.changed).length : 0;
        valPreview = shiftsCount > 0 ? `${shiftsCount} shifts` : 'invariant OK';
      } else if (step.phase.includes('TERMINATION')) {
        badgeStyle = 'background:rgba(255,181,71,0.15); color:#fbbf24; border:1px solid rgba(255,181,71,0.3);';
        valPreview = 'Converged';
      } else {
        badgeStyle = 'background:rgba(255,255,255,0.06); color:var(--text-secondary); border:1px solid var(--border-subtle);';
      }

      const cleanDesc = (step.description || '')
        .replace(/\$(\d+(?:\.\d+)?)/g, (m, p1) => {
          const n = parseFloat(p1);
          return (!isNaN(n) ? n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : p1) + ' pts';
        })
        .replace(/\$/g, '');
      const cleanAction = (step.action || '')
        .replace(/\$(\d+(?:\.\d+)?)/g, (m, p1) => {
          const n = parseFloat(p1);
          return (!isNaN(n) ? n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : p1) + ' pts';
        })
        .replace(/\$/g, '');

      item.innerHTML = `
        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:4px; gap:4px;">
          <div style="display:flex; align-items:center; gap:6px;">
            <span style="font-family:var(--font-mono); font-weight:700; font-size:0.75rem; color:var(--text-secondary);">#${step.stepNumber}</span>
            <span class="badge" style="font-size:0.58rem; padding:1px 5px; ${badgeStyle}">${badgeLabel}</span>
          </div>
          ${valPreview ? `<span style="font-family:var(--font-mono); font-size:0.68rem; font-weight:600; color:var(--text-secondary);">${valPreview}</span>` : ''}
        </div>
        <div style="font-weight:600; font-size:0.8rem; color:var(--text-primary); text-overflow:ellipsis; overflow:hidden; white-space:nowrap;">
          ${cleanAction}
        </div>
        <div style="font-size:0.7rem; color:var(--text-muted); line-height:1.3; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; margin-top:2px;">
          ${cleanDesc}
        </div>
      `;

      item.addEventListener('click', () => {
        this.jumpToStep(idx);
      });

      list.appendChild(item);
    });
  },

  buildPedagogicalBreakdown(step, nextStep) {
    const phase = step.phase || '';
    const details = step.details || {};
    let what = '';
    let why = '';
    let result = '';
    let nextAction = nextStep
      ? `Step #${nextStep.stepNumber} (${nextStep.phase}): ${nextStep.action}`
      : 'Algorithm has converged. Minimum-Cost Maximum-Flow — Global Minimum-Cost Solution deployed to CDN fleet.';

    if (phase.includes('INIT')) {
      what = `The algorithm builds the network graph connecting the traffic source, 5 user regions, 4 edge servers, and the destination sink.`;
      why = `Before routing any traffic, the system needs to know all server capacities and network link costs.`;
      result = `The initial network is ready with ${details.total_nodes || 12} nodes, zero active traffic (0 req/s), and full available capacity on all transit links.`;
      nextAction = `Runs Dijkstra's algorithm to search for the cheapest available path to route the first batch of traffic.`;
    } else if (phase.includes('SEARCH')) {
      const hops = (step.pathNodeNames && step.pathNodeNames.length > 0)
        ? step.pathNodeNames.join(' &rarr; ')
        : (details.shortest_path ? details.shortest_path.replace(/ -> /g, ' &rarr; ') : 'Source &rarr; Region &rarr; Edge POP &rarr; Sink');
      const dist = details.reduced_distance_sink || details.path_reduced_distance || details.dist_sink || details.min_dist_to_sink || (step.pathCost != null ? step.pathCost : 0);
      what = `Dijkstra searches the residual network to find the lowest-cost path from traffic Source to destination Sink.`;
      why = `To guarantee that traffic is always routed along the most cost-effective path available at each step.`;
      result = `Found cheapest path: <strong style="color:var(--accent-blue);">${hops}</strong> with path reduced distance <strong style="color:var(--accent-blue); font-family:var(--font-mono);">d(T) = ${dist} pts</strong>.`;
      nextAction = `Sends the maximum safe flow (bottleneck capacity) along this discovered path.`;
    } else if (phase.includes('AUGMENT') || phase.includes('ASSIGN')) {
      const hops = (step.pathNodeNames && step.pathNodeNames.length > 0)
        ? step.pathNodeNames.join(' &rarr; ')
        : (details.shortest_path ? details.shortest_path.replace(/ -> /g, ' &rarr; ') : 'Source &rarr; Region &rarr; Edge POP &rarr; Sink');
      const flow = step.bottleneckFlow || details.bottleneck_capacity || 0;
      const unitCost = step.pathCost || details.path_true_unit_cost || '0.00';
      const cumFlow = step.cumulativeFlow || details.cumulative_routed_flow || flow;
      what = `The algorithm sends traffic through the selected path. It reduces the remaining capacity on forward edges and updates reverse edges so that earlier decisions can be changed if needed.`;
      why = `To deliver traffic from user regions to edge servers without exceeding link or server capacity limits.`;
      result = `Successfully routed <strong style="color:var(--accent-emerald);">+${typeof flow === 'number' ? flow.toLocaleString() : flow} req/s</strong> through <span style="color:var(--text-primary); font-weight:600;">${hops}</span> at ${unitCost} pts/req (Cumulative routed: ${typeof cumFlow === 'number' ? cumFlow.toLocaleString() : cumFlow} req/s).`;
      nextAction = `Updates Johnson node potentials to keep all edge costs non-negative for the next Dijkstra search.`;
    } else if (phase.includes('POTENTIAL') || phase.includes('EVALUATION')) {
      const shiftsCount = step.potentialShifts ? step.potentialShifts.filter(s => s.changed).length : 0;
      what = `Johnson potentials help Dijkstra find the cheapest path, even when reverse edges are present.`;
      why = `When traffic is pushed, reverse edges get negative costs. Node potentials adjust edge weights so all path costs stay non-negative, allowing fast Dijkstra search without Bellman-Ford recomputation.`;
      result = `Updated node potentials across the shortest-path tree (${shiftsCount > 0 ? `${shiftsCount} nodes adjusted` : 'invariant verified'}). Reverse edges allow the algorithm to undo or change an earlier routing decision if a better path is found.`;
      nextAction = `Begins the next iteration by running Dijkstra to search for another augmenting path.`;
    } else if (phase.includes('TERMINATION')) {
      const delivered = details.total_flow_delivered || `${details.target_flow || '13,014 req/s'}`;
      const rawCost = details.total_continuous_cost || `${(this.currentSnapshot?.routing?.totalRoutingCost || 209841.7).toFixed(2)} pts`;
      const costNum = parseFloat(String(rawCost).replace(/[^0-9.-]/g, ''));
      const cost = !isNaN(costNum)
        ? `${costNum.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} pts`
        : String(rawCost).replace(/\$/g, '').trim() + (String(rawCost).includes('pts') ? '' : ' pts');
      what = `The Min-Cost Max-Flow routing process has completed successfully.`;
      why = `All client regional ingress demands have been satisfied, and no negative-cost residual cycles exist in the network.`;
      result = `Delivered <strong style="color:var(--accent-emerald);">${delivered}</strong> across edge servers at global minimum cost <strong style="color:var(--accent-blue);">${cost}</strong> with zero unserved traffic.`;
      nextAction = `Optimal routing plan is finalized and deployed to the CDN edge server fleet.`;
    } else {
      what = step.action || 'Algorithm operation executed.';
      why = step.description || 'Necessary step in Successive Shortest Path MCMF.';
      result = 'Residual flow network state updated.';
      nextAction = nextStep ? `Proceeds to Step #${nextStep.stepNumber}` : 'Convergence reached.';
    }

    return `
      <div style="background:rgba(5,9,20,0.65); border:1px solid var(--border-subtle); border-radius:var(--radius-sm); padding:11px 14px; margin-bottom:12px;">
        <div style="font-size:0.72rem; font-weight:700; color:var(--accent-blue); text-transform:uppercase; letter-spacing:0.04em; margin-bottom:8px; display:flex; align-items:center; gap:6px;">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/></svg>
          DAA Algorithm Step Explanation (Viva Guide)
        </div>
        <div style="display:grid; grid-template-columns:1fr; gap:7px; font-size:0.77rem; line-height:1.45;">
          <div><strong style="color:var(--accent-blue);">&#9658; 1. What is happening?</strong> <span style="color:var(--text-primary);">${what}</span></div>
          <div><strong style="color:var(--accent-emerald);">&#9658; 2. Why is this step needed?</strong> <span style="color:var(--text-secondary);">${why}</span></div>
          <div><strong style="color:var(--accent-amber);">&#9658; 3. What is the result of this step?</strong> <span style="color:var(--text-secondary);">${result}</span></div>
          <div><strong style="color:#00D9FF;">&#9658; 4. What does the algorithm do next?</strong> <span style="color:var(--text-muted);">${nextAction}</span></div>
        </div>
      </div>
    `;
  },

  renderStep(index) {
    if (!this.currentTrace || !this.currentTrace.steps || this.currentTrace.steps.length === 0) {
      return;
    }

    const steps = this.currentTrace.steps;
    this.currentStepIndex = Math.max(0, Math.min(steps.length - 1, index));
    const step = steps[this.currentStepIndex];

    // Update Counter & Progress
    const counterElem = document.getElementById('traceStepCounter');
    if (counterElem) {
      counterElem.textContent = `Step ${this.currentStepIndex + 1} of ${steps.length}`;
    }

    const progressFill = document.getElementById('traceStepProgressFill');
    if (progressFill) {
      const pct = ((this.currentStepIndex + 1) / steps.length) * 100;
      progressFill.style.width = `${pct}%`;
    }

    // Update Active Step Card
    const titleElem = document.getElementById('stepActionTitle');
    if (titleElem) titleElem.textContent = step.action;

    const phaseElem = document.getElementById('stepPhaseBadge');
    if (phaseElem) {
      phaseElem.textContent = step.phase;
      let badgeClass = 'badge-blue';
      if (step.phase.includes('INIT')) badgeClass = 'badge-blue';
      else if (step.phase.includes('AUGMENT') || step.phase.includes('ASSIGN')) badgeClass = 'badge-emerald';
      else if (step.phase.includes('POTENTIAL') || step.phase.includes('EVALUATION')) badgeClass = 'badge-amber';
      else if (step.phase.includes('EXHAUSTED')) badgeClass = 'badge-orange';
      else if (step.phase.includes('FALLBACK')) badgeClass = 'badge-rose';
      else if (step.phase.includes('TERMINATION')) badgeClass = 'badge-emerald';
      phaseElem.className = `badge ${badgeClass}`;
    }

    const descElem = document.getElementById('stepDescriptionText');
    if (descElem) {
      const nextStep = steps[this.currentStepIndex + 1] || null;
      descElem.innerHTML = this.buildPedagogicalBreakdown(step, nextStep);
    }

    // Render Step Details Grid
    const detailsContainer = document.getElementById('stepDetailsGrid');
    if (detailsContainer) {
      detailsContainer.innerHTML = '';
      const details = step.details || {};

      if (Object.keys(details).length === 0) {
        detailsContainer.innerHTML = '<span style="color:var(--text-muted); font-size:0.8rem;">No additional variables logged for this step.</span>';
      } else {
        for (const [key, val] of Object.entries(details)) {
          // Skip residual_capacity_updates or potential_shifts from small grid if displayed in dedicated table below
          if (key === 'residual_capacity_updates' || key === 'potential_shifts' || key === 'dijkstra_distances') continue;
          const detailCard = document.createElement('div');
          detailCard.className = 'inspector-detail-box';
          let cleanKey = key.replace(/_/g, ' ').toUpperCase();
          let cleanVal = val;
          if (key === 'reduced_distance_sink') {
            cleanKey = 'REDUCED DISTANCE d(T)';
          } else if (key === 'shortest_path') {
            cleanKey = 'SHORTEST PATH';
          } else if (key === 'bottleneck_capacity') {
            cleanKey = 'BOTTLENECK FLOW Δf';
          } else if (key === 'total_continuous_cost') {
            cleanKey = 'TOTAL ROUTING OBJECTIVE';
            const costNum = parseFloat(String(val).replace(/[^0-9.-]/g, ''));
            cleanVal = !isNaN(costNum)
              ? `${costNum.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} pts`
              : String(val).replace(/\$/g, '').trim() + (String(val).includes('pts') ? '' : ' pts');
          }
          detailCard.innerHTML = `
            <div class="inspector-detail-label">${cleanKey}</div>
            <div class="inspector-detail-value">${cleanVal}</div>
          `;
          detailsContainer.appendChild(detailCard);
        }
      }
    }

    // Render Dedicated Step Residual & Path Workspace Container
    const residualContainer = document.getElementById('stepResidualChangesContainer');
    if (residualContainer) {
      residualContainer.innerHTML = '';
      const phase = step.phase || '';

      if (phase.includes('AUGMENT') || phase.includes('ASSIGN')) {
        const pathHops = step.pathNodeNames && step.pathNodeNames.length > 0 ? step.pathNodeNames : [];
        const pathStr = pathHops.map(n => `<span class="badge badge-emerald" style="font-weight:700; font-size:0.75rem;">${n}</span>`).join('<span style="color:var(--text-muted); font-size:0.85rem; margin:0 4px;">&rarr;</span>');
        const bottleneckVal = step.bottleneckFlow || step.details?.bottleneck_capacity || 0;

        let edgeRowsHtml = '';
        const updates = step.edgeUpdates || [];
        if (updates.length > 0) {
          updates.forEach(u => {
            const isBottleneck = !u.isReverse && (u.newResidual === 0);
            const rowClass = isBottleneck ? 'class="bottleneck-row"' : '';
            const typeBadge = u.isReverse
              ? '<span class="badge badge-purple" style="font-size:0.6rem; padding:1px 5px;">REVERSE</span>'
              : '<span class="badge badge-blue" style="font-size:0.6rem; padding:1px 5px;">FORWARD</span>';
            const bottleneckBadge = isBottleneck
              ? `<span class="badge badge-amber" style="font-size:0.62rem; font-weight:700; padding:1px 6px;">&Delta;f BOTTLENECK (${bottleneckVal})</span>`
              : '<span style="color:var(--text-muted);">-</span>';

            edgeRowsHtml += `
              <tr ${rowClass}>
                <td style="font-weight:600; color:var(--text-primary);">${u.fromName} &rarr; ${u.toName}</td>
                <td>${typeBadge}</td>
                <td><span style="color:var(--text-muted);">${u.prevFlow}</span> &rarr; <span class="math-highlight">${u.newFlow}</span> req/s</td>
                <td><span style="color:var(--text-muted);">${u.prevResidual}</span> &rarr; <span class="${u.newResidual === 0 ? 'math-highlight-amber' : 'math-highlight-cyan'}">${u.newResidual}</span></td>
                <td>c<sup>&pi;</sup> = ${u.reducedCost ?? 0}</td>
                <td>${bottleneckBadge}</td>
              </tr>
            `;
          });
        }

        residualContainer.innerHTML = `
          <div style="background:rgba(10, 18, 34, 0.7); border:1px solid var(--border-subtle); border-radius:var(--radius-sm); padding:10px 14px; margin-top:8px;">
            <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px; margin-bottom:8px;">
              <div style="font-size:0.75rem; font-weight:700; color:var(--accent-emerald); text-transform:uppercase; letter-spacing:0.04em;">
                Selected Augmenting Path P
              </div>
              <div style="font-size:0.75rem; font-family:var(--font-mono); color:var(--accent-amber); font-weight:700;">
                Bottleneck Capacity &Delta;f = ${typeof bottleneckVal === 'number' ? bottleneckVal.toLocaleString() : bottleneckVal} req/s
              </div>
            </div>
            <div style="display:flex; align-items:center; flex-wrap:wrap; gap:4px; margin-bottom:10px; padding:6px 10px; background:rgba(0,0,0,0.25); border-radius:4px;">
              ${pathStr || '<span style="color:var(--text-muted); font-size:0.75rem;">Path nodes logged in trace.</span>'}
            </div>
            ${updates.length > 0 ? `
              <div style="font-size:0.72rem; font-weight:600; color:var(--text-secondary); margin-bottom:4px; text-transform:uppercase;">
                Residual Edge State Transitions (Forward &amp; Reverse Capacities)
              </div>
              <div style="overflow-x:auto;">
                <table class="residual-delta-table">
                  <thead>
                    <tr>
                      <th>Directed Arc</th>
                      <th>Arc Type</th>
                      <th>Flow (&Delta;f)</th>
                      <th>Residual (c<sub>f</sub>)</th>
                      <th>Reduced Cost</th>
                      <th>Bottleneck</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${edgeRowsHtml}
                  </tbody>
                </table>
              </div>
            ` : ''}
          </div>
        `;
      } else if (phase.includes('PATH_SEARCH')) {
        const pathHops = step.pathNodeNames && step.pathNodeNames.length > 0 ? step.pathNodeNames : [];
        const pathStr = pathHops.map(n => `<span class="badge badge-blue" style="font-weight:700; font-size:0.75rem;">${n}</span>`).join('<span style="color:var(--text-muted); font-size:0.85rem; margin:0 4px;">&rarr;</span>');

        let relaxHtml = '';
        const relaxations = step.relaxations || [];
        const relaxedEdges = relaxations.filter(r => r.relaxed);
        if (relaxedEdges.length > 0) {
          relaxHtml = `
            <div style="font-size:0.72rem; font-weight:600; color:var(--text-secondary); margin-top:10px; margin-bottom:4px; text-transform:uppercase;">
              Dijkstra Priority Queue Relaxations (${relaxedEdges.length} Arcs Relaxed)
            </div>
            <div style="overflow-x:auto;">
              <table class="residual-delta-table">
                <thead>
                  <tr>
                    <th>Relaxed Arc</th>
                    <th>Reduced Cost c<sup>&pi;</sup></th>
                    <th>Previous Dist</th>
                    <th>New Distance</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  ${relaxedEdges.slice(0, 8).map(r => `
                    <tr>
                      <td style="font-weight:600; color:var(--text-primary);">${r.uName} &rarr; ${r.vName}</td>
                      <td style="color:var(--accent-blue); font-family:var(--font-mono);">${r.reducedCost ?? r.redCost ?? 0}</td>
                      <td style="color:var(--text-muted);">${r.prevDistV === -1 ? '&infin;' : r.prevDistV}</td>
                      <td style="color:var(--accent-emerald); font-weight:700;">${r.newDistV}</td>
                      <td><span class="badge badge-emerald" style="font-size:0.6rem; padding:1px 5px;">RELAXED</span></td>
                    </tr>
                  `).join('')}
                </tbody>
              </table>
            </div>
          `;
        }

        residualContainer.innerHTML = `
          <div style="background:rgba(10, 18, 34, 0.7); border:1px solid var(--border-subtle); border-radius:var(--radius-sm); padding:10px 14px; margin-top:8px;">
            <div style="font-size:0.75rem; font-weight:700; color:var(--accent-blue); text-transform:uppercase; letter-spacing:0.04em; margin-bottom:6px;">
              Dijkstra Shortest Path Search across Residual Arcs
            </div>
            <div style="font-size:0.74rem; color:var(--text-secondary); margin-bottom:8px;">
              Evaluating reduced costs c<sup>&pi;</sup>(u,v) = c(u,v) + &pi;(u) - &pi;(v) &ge; 0 to find lowest-cost augmenting path.
            </div>
            <div style="display:flex; align-items:center; flex-wrap:wrap; gap:4px; padding:6px 10px; background:rgba(0,0,0,0.25); border-radius:4px;">
              ${pathStr || '<span style="color:var(--text-muted); font-size:0.75rem;">Evaluating shortest path candidates...</span>'}
            </div>
            ${relaxHtml}
          </div>
        `;
      } else if (phase.includes('POTENTIAL_UPDATE')) {
        const shifts = step.potentialShifts || [];
        let shiftRowsHtml = '';
        if (shifts.length > 0) {
          shiftRowsHtml = shifts.map(s => {
            const isShifted = s.changed || s.dist > 0;
            return `
              <tr style="${isShifted ? 'background:rgba(167, 139, 250, 0.08);' : ''}">
                <td style="font-weight:600; color:var(--text-primary);">${s.nodeName}</td>
                <td style="color:var(--text-muted); font-family:var(--font-mono);">&pi; = ${s.prevPi ?? s.prevPotential ?? 0}</td>
                <td style="color:var(--accent-blue); font-family:var(--font-mono);">+${s.dist ?? s.shortestDist ?? 0}</td>
                <td style="color:#A78BFA; font-weight:700; font-family:var(--font-mono);">&pi;' = ${s.updatedPi ?? s.newPotential ?? 0}</td>
                <td>
                  ${isShifted
                ? '<span class="badge badge-purple" style="font-size:0.6rem; padding:1px 6px;">SHIFTED</span>'
                : '<span style="color:var(--text-muted); font-size:0.65rem;">UNCHANGED</span>'}
                </td>
              </tr>
            `;
          }).join('');
        }

        residualContainer.innerHTML = `
          <div style="background:rgba(10, 18, 34, 0.7); border:1px solid var(--border-subtle); border-radius:var(--radius-sm); padding:10px 14px; margin-top:8px;">
            <div style="font-size:0.75rem; font-weight:700; color:#A78BFA; text-transform:uppercase; letter-spacing:0.04em; margin-bottom:6px;">
              Johnson Dual Node Potentials Shift &pi;'(v) &larr; &pi;(v) + dist(v)
            </div>
            <div style="font-size:0.74rem; color:var(--text-secondary); margin-bottom:8px;">
              Guarantees reduced cost c<sup>&pi;'</sup>(u,v) = c<sup>&pi;</sup>(u,v) + dist[u] - dist[v] &ge; 0 via Dijkstra Triangle Inequality.
            </div>
            ${shifts.length > 0 ? `
              <div style="overflow-x:auto;">
                <table class="residual-delta-table">
                  <thead>
                    <tr>
                      <th>Node Name</th>
                      <th>Previous Potential</th>
                      <th>Shortest Dist d(v)</th>
                      <th>Updated Potential &pi;'</th>
                      <th>Transformation</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${shiftRowsHtml}
                  </tbody>
                </table>
              </div>
            ` : '<div style="font-size:0.75rem; color:var(--text-muted);">Potential shifts logged in trace details.</div>'}
          </div>
        `;
      } else if (phase.includes('INIT')) {
        residualContainer.innerHTML = `
          <div style="background:rgba(10, 18, 34, 0.7); border:1px solid var(--border-subtle); border-radius:var(--radius-sm); padding:12px 14px; margin-top:8px;">
            <div style="font-size:0.78rem; font-weight:700; color:var(--accent-blue); text-transform:uppercase; letter-spacing:0.04em; margin-bottom:6px;">
              Initial Residual Graph State (Zero Initial Flow)
            </div>
            <div style="font-size:0.75rem; color:var(--text-secondary); line-height:1.5;">
              The layered network graph has been initialized with super-source <strong>Source (S)</strong>, regional ingress nodes, edge server POPs, and super-sink <strong>Sink (T)</strong>.
              All edge flows are initially <strong>f(u,v) = 0</strong>, forward residual capacities equal full link bandwidths <strong>c<sub>f</sub>(u,v) = c(u,v)</strong>, and all node potentials are <strong>&pi;(v) = 0</strong>.
            </div>
            <div style="margin-top:8px; padding:6px 10px; background:rgba(0,217,255,0.06); border-left:3px solid var(--accent-blue); font-size:0.72rem; color:var(--accent-blue);">
              <strong>Intermediate State Notice:</strong> Step #1 represents the pre-computation baseline. No traffic flow paths or candidate assignments have been selected yet.
            </div>
          </div>
        `;
      } else if (phase.includes('TERMINATION')) {
        residualContainer.innerHTML = `
          <div style="background:rgba(10, 18, 34, 0.7); border:1px solid rgba(16, 185, 129, 0.35); border-radius:var(--radius-sm); padding:12px 14px; margin-top:8px;">
            <div style="font-size:0.78rem; font-weight:700; color:var(--accent-emerald); text-transform:uppercase; letter-spacing:0.04em; margin-bottom:6px;">
              Global Optimality Criterion Verified
            </div>
            <div style="font-size:0.75rem; color:var(--text-secondary); line-height:1.5;">
              The successive shortest path augmentation loop has terminated. All ingress demands have been satisfied or all augmenting paths to Sink (T) have reached capacity <strong>min<sub>e &isin; P</sub> c<sub>f</sub>(e) = 0</strong>.
              Because all reduced costs satisfy <strong>c<sup>&pi;</sup>(u,v) &ge; 0</strong> throughout the execution, the resulting flow distribution is mathematically guaranteed to be the <strong>Global Minimum-Cost Max-Flow</strong>.
            </div>
          </div>
        `;
      }
    }

    // Highlight active timeline step item and scroll into view
    const timelineItems = document.querySelectorAll('.inspector-step-item');
    timelineItems.forEach((item, idx) => {
      if (idx === this.currentStepIndex) {
        item.classList.add('active');
        item.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      } else {
        item.classList.remove('active');
      }
    });

    // Update Prev / Next button disabled state
    const btnPrev = document.getElementById('btnTracePrev');
    const btnNext = document.getElementById('btnTraceNext');
    if (btnPrev) btnPrev.disabled = (this.currentStepIndex === 0);
    if (btnNext) btnNext.disabled = (this.currentStepIndex === steps.length - 1);

    // Update Interactive Graph Execution Visualizer
    GraphVisualizer.renderStep(this.currentStepIndex);

    // Update Live Mathematical Formulation Panel
    this.renderMathProof(step);
  },

  renderMathProof(step) {
    const el = document.getElementById('inspectorMathProof');
    if (!el) return;

    const phase = step?.phase || '';
    const details = step?.details || {};
    let mathHtml = '';

    if (phase.includes('INIT')) {
      const totalNodes = details.total_nodes || '12';
      const targetFlow = details.target_flow || '0 req/s';
      mathHtml = `
        <div class="math-proof-chamber">
          <div class="math-proof-header">
            <span style="font-size:0.75rem; font-weight:700; color:var(--accent-blue); text-transform:uppercase; letter-spacing:0.04em;">
              Phase 0: Graph Formulation &amp; Potentials
            </span>
            <span class="math-iter-counter">INIT &bull; |V|=${totalNodes}</span>
          </div>
          <div class="math-formula-grid">
            <div class="math-formula-card">
              <div class="math-formula-label">Residual Capacity Initialization</div>
              <div class="math-formula-expr">&forall; (u,v) &isin; E: &nbsp; c<sub>f</sub>(u,v) = c(u,v), &nbsp; c<sub>f</sub>(v,u) = 0</div>
              <div class="math-formula-desc">All forward links carry full bandwidth capacity. Reverse links set to 0.</div>
            </div>
            <div class="math-formula-card">
              <div class="math-formula-label">Initial Dual Potentials</div>
              <div class="math-formula-expr">&forall; v &isin; V: &nbsp; <span class="math-highlight-cyan">&pi;(v) = 0</span></div>
              <div class="math-formula-desc">Initial node potentials set to zero since all base link costs c(u,v) &ge; 0.</div>
            </div>
            <div class="math-formula-card">
              <div class="math-formula-label">Target Max-Flow Demand</div>
              <div class="math-formula-expr">&Sigma; b(v) = <span class="math-highlight">${targetFlow}</span></div>
              <div class="math-formula-desc">Total regional ingress demand required to be pushed to Sink.</div>
            </div>
          </div>
        </div>
      `;
    } else if (phase.includes('AUGMENT') || phase.includes('ASSIGN')) {
      const bottleneck = step.bottleneckFlow || details.bottleneck_capacity || '1,250';
      const cumFlow = step.cumulativeFlow || details.cumulative_routed_flow || bottleneck;
      const unitCost = step.pathCost || details.path_true_unit_cost || '0.00';
      const cumCost = step.cumulativeObjectiveCost || details.cumulative_objective_cost || '0.00';
      const incCost = step.incrementalPathCost || details.incremental_path_cost || '0.00';

      mathHtml = `
        <div class="math-proof-chamber">
          <div class="math-proof-header">
            <span style="font-size:0.75rem; font-weight:700; color:var(--accent-emerald); text-transform:uppercase; letter-spacing:0.04em;">
              Phase 2: Successive Flow Augmentation
            </span>
            <span class="math-iter-counter">Pushed &Delta;f = ${typeof bottleneck === 'number' ? bottleneck.toLocaleString() : bottleneck} req/s</span>
          </div>
          <div class="math-formula-grid">
            <div class="math-formula-card">
              <div class="math-formula-label">Bottleneck Capacity Calculation</div>
              <div class="math-formula-expr">&Delta;f = min<sub>(u,v) &isin; P</sub> c<sub>f</sub>(u,v) = <span class="math-highlight-amber">${typeof bottleneck === 'number' ? bottleneck.toLocaleString() : bottleneck} req/s</span></div>
              <div class="math-formula-desc">Minimum remaining residual capacity along selected augmenting path P.</div>
            </div>
            <div class="math-formula-card">
              <div class="math-formula-label">Flow Update &amp; Conservation</div>
              <div class="math-formula-expr">f<sub>new</sub>(u,v) &larr; f<sub>old</sub>(u,v) + &Delta;f &emsp; [&Sigma;f = <span class="math-highlight">${typeof cumFlow === 'number' ? cumFlow.toLocaleString() : cumFlow} req/s</span>]</div>
              <div class="math-formula-desc">Forward capacity reduced: c<sub>f</sub> &larr; c<sub>f</sub> - &Delta;f. Reverse capacity increased: c<sub>f</sub><sup>rev</sup> &larr; c<sub>f</sub><sup>rev</sup> + &Delta;f.</div>
            </div>
            <div class="math-formula-card">
              <div class="math-formula-label">Cost Objective Accumulation</div>
              <div class="math-formula-expr">&Delta;Cost = &Delta;f &times; c(P) = <span class="math-highlight-cyan">${typeof incCost === 'number' ? incCost.toLocaleString() : incCost} pts</span></div>
              <div class="math-formula-desc">True path unit cost: ${unitCost} | Cumulative objective cost: ${typeof cumCost === 'number' ? cumCost.toLocaleString() : cumCost}</div>
            </div>
          </div>
        </div>
      `;
    } else if (phase.includes('POTENTIAL') || phase.includes('EVALUATION')) {
      const distSink = details.dist_sink || details.reduced_distance_sink || '0';
      mathHtml = `
        <div class="math-proof-chamber">
          <div class="math-proof-header">
            <span style="font-size:0.75rem; font-weight:700; color:#A78BFA; text-transform:uppercase; letter-spacing:0.04em;">
              Phase 3: Johnson Dual Potentials Shift
            </span>
            <span class="math-iter-counter">&pi;'(v) &larr; &pi;(v) + d(v)</span>
          </div>
          <div class="math-formula-grid">
            <div class="math-formula-card">
              <div class="math-formula-label">Node Potential Transformation</div>
              <div class="math-formula-expr">&pi;<sub>k+1</sub>(v) &larr; &pi;<sub>k</sub>(v) + d(v) &emsp; &forall; v &isin; V</div>
              <div class="math-formula-desc">Sink shortest distance d(T) = ${distSink}. Shifts maintain relative shortest path tree order.</div>
            </div>
            <div class="math-formula-card">
              <div class="math-formula-label">Non-Negative Reduced Cost Invariant</div>
              <div class="math-formula-expr">c<sup>&pi;'</sup>(u,v) = c<sup>&pi;</sup>(u,v) + d(u) - d(v) &ge; <span class="math-highlight">0</span></div>
              <div class="math-formula-desc">By Dijkstra triangle inequality d(v) &le; d(u) + c<sup>&pi;</sup>(u,v), all edge weights remain &ge; 0.</div>
            </div>
            <div class="math-formula-card">
              <div class="math-formula-label">Algorithmic Complexity Guarantee</div>
              <div class="math-formula-expr">Complexity: <span class="math-highlight-cyan">O(|E| + |V| log |V|)</span> per iteration</div>
              <div class="math-formula-desc">Enables Dijkstra min-heap priority queue without expensive Bellman-Ford O(VE) recomputation.</div>
            </div>
          </div>
        </div>
      `;
    } else if (phase.includes('TERMINATION')) {
      const delivered = details.total_flow_delivered || `${details.target_flow || '13,014 req/s'}`;
      const rawCost = details.total_continuous_cost || `${(this.currentSnapshot?.routing?.totalRoutingCost || 209841.7).toFixed(2)} pts`;
      const costNum = parseFloat(String(rawCost).replace(/[^0-9.-]/g, ''));
      const cost = !isNaN(costNum)
        ? `${costNum.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} pts`
        : String(rawCost).replace(/\$/g, '').trim() + (String(rawCost).includes('pts') ? '' : ' pts');
      const iters = details.total_iterations || '13';
      mathHtml = `
        <div class="math-proof-chamber">
          <div class="math-proof-header">
            <span style="font-size:0.75rem; font-weight:700; color:var(--accent-emerald); text-transform:uppercase; letter-spacing:0.04em;">
              Phase 4: Global Optimality Convergence
            </span>
            <span class="math-iter-counter">CONVERGED &bull; ${iters} Iters</span>
          </div>
          <div class="math-formula-grid">
            <div class="math-formula-card">
              <div class="math-formula-label">Max-Flow Termination Condition</div>
              <div class="math-formula-expr">&forall; paths P from S to T: &nbsp; <span class="math-highlight-amber">min<sub>e &isin; P</sub> c<sub>f</sub>(e) = 0</span></div>
              <div class="math-formula-desc">All augmenting paths across residual network G<sub>f</sub> are fully exhausted.</div>
            </div>
            <div class="math-formula-card">
              <div class="math-formula-label">Klein Cycle-Canceling Theorem</div>
              <div class="math-formula-expr">&forall; directed cycles C in G<sub>f</sub>: &nbsp; &sum;<sub>e &isin; C</sub> c<sup>&pi;</sup>(e) &ge; <span class="math-highlight">0</span></div>
              <div class="math-formula-desc">No negative-cost residual cycles exist &rArr; flow distribution is mathematically guaranteed to be the Minimum-Cost Maximum-Flow — Global Minimum-Cost Solution.</div>
            </div>
            <div class="math-formula-card">
              <div class="math-formula-label">Optimal Solution Metrics</div>
              <div class="math-formula-expr">Flow: <span class="math-highlight">${delivered}</span> &bull; Cost: <span class="math-highlight-cyan">${cost}</span></div>
              <div class="math-formula-desc">Target traffic satisfied at the theoretical minimum continuous cost.</div>
            </div>
          </div>
        </div>
      `;
    } else {
      const pathDist = details.reduced_distance_sink || details.path_reduced_distance || details.dist_sink || details.min_dist_to_sink || (step.pathCost != null ? step.pathCost : '0');
      mathHtml = `
        <div class="math-proof-chamber">
          <div class="math-proof-header">
            <span style="font-size:0.75rem; font-weight:700; color:var(--accent-blue); text-transform:uppercase; letter-spacing:0.04em;">
              Phase 1: Dijkstra Shortest Path Search
            </span>
            <span class="math-iter-counter">d(T) = ${pathDist}</span>
          </div>
          <div class="math-formula-grid">
            <div class="math-formula-card">
              <div class="math-formula-label">Priority Queue Edge Relaxation</div>
              <div class="math-formula-expr">d(v) &larr; min { d(v), &nbsp; d(u) + c<sup>&pi;</sup>(u,v) }</div>
              <div class="math-formula-desc">Relaxes incident forward and reverse edges where residual capacity c<sub>f</sub>(u,v) &gt; 0.</div>
            </div>
            <div class="math-formula-card">
              <div class="math-formula-label">Johnson Reduced Cost Formulation</div>
              <div class="math-formula-expr">c<sup>&pi;</sup>(u,v) = c(u,v) + &pi;(u) - &pi;(v) &ge; <span class="math-highlight">0</span></div>
              <div class="math-formula-desc">Non-negative reduced edge weights permit optimal Dijkstra greedy exploration.</div>
            </div>
            <div class="math-formula-card">
              <div class="math-formula-label">Discovered Path Reduced Distance</div>
              <div class="math-formula-expr">dist(Sink) = <span class="math-highlight-cyan">${pathDist}</span></div>
              <div class="math-formula-desc">Minimum-cost augmenting path found via predecessor backtracking.</div>
            </div>
          </div>
        </div>
      `;
    }

    el.innerHTML = mathHtml;
  },

  nextStep() {
    if (!this.currentTrace || !this.currentTrace.steps) return;
    if (this.currentStepIndex < this.currentTrace.steps.length - 1) {
      this.renderStep(this.currentStepIndex + 1);
    } else {
      this.stopAutoPlay();
    }
  },

  prevStep() {
    if (this.currentStepIndex > 0) {
      this.renderStep(this.currentStepIndex - 1);
    }
  },

  jumpToStep(idx) {
    this.renderStep(idx);
  },

  toggleAutoPlay() {
    if (this.isPlaying) {
      this.stopAutoPlay();
    } else {
      this.startAutoPlay();
    }
  },

  startAutoPlay() {
    this.isPlaying = true;
    const btnPlay = document.getElementById('btnTracePlay');
    if (btnPlay) {
      btnPlay.innerHTML = `<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="4" width="4" height="16"/><rect x="14" y="4" width="4" height="16"/></svg> Pause`;
      btnPlay.classList.add('btn-secondary');
      btnPlay.classList.remove('btn-outline');
    }

    // If at the end, restart from step 0
    if (this.currentTrace && this.currentStepIndex >= this.currentTrace.steps.length - 1) {
      this.renderStep(0);
    }

    const interval = Math.max(200, Math.round(1200 / (this.playbackSpeed || 1.0)));
    this.autoPlayTimer = setInterval(() => {
      if (this.currentTrace && this.currentStepIndex < this.currentTrace.steps.length - 1) {
        this.nextStep();
      } else {
        this.stopAutoPlay();
      }
    }, interval);
  },

  stopAutoPlay() {
    this.isPlaying = false;
    if (this.autoPlayTimer) {
      clearInterval(this.autoPlayTimer);
      this.autoPlayTimer = null;
    }
    const btnPlay = document.getElementById('btnTracePlay');
    if (btnPlay) {
      btnPlay.innerHTML = `<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><polygon points="5 3 19 12 5 21 5 3"/></svg> Play`;
      btnPlay.classList.remove('btn-secondary');
      btnPlay.classList.add('btn-outline');
    }
  },

  renderFinalDecision() {
    if (!this.currentSnapshot) return;

    const routing = this.currentSnapshot.routing || {};
    const allocations = routing.allocations || [];

    // Filter only region-to-server and region-to-origin allocations for clean readability
    const clientAllocs = allocations.filter(a =>
      !a.from.includes('Source') && !a.to.includes('Sink') && a.flow > 0.01
    );

    // Compute server-level load tier penalty costs (Server -> Sink allocations)
    const serverLoadCosts = {};
    const serverTotalFlows = {};
    allocations.forEach(a => {
      if (a.to.includes('Sink') && a.totalCost) {
        serverLoadCosts[a.from] = (serverLoadCosts[a.from] || 0) + Number(a.totalCost);
      }
    });
    clientAllocs.forEach(a => {
      serverTotalFlows[a.to] = (serverTotalFlows[a.to] || 0) + (Number(a.flow) || 0);
    });

    // Augment client allocations with authoritative effective unit costs and row totals
    let computedTotalCost = 0;
    const processedAllocs = clientAllocs.map(a => {
      const flowVal = Number(a.flow) || 0;
      const baseUnitCost = Number(a.unitCost) || 0;
      const baseTransitCost = Number(a.totalCost) || (flowVal * baseUnitCost);
      
      const serverFlow = serverTotalFlows[a.to] || flowVal || 1;
      const serverPenaltyTotal = serverLoadCosts[a.to] || 0;
      const loadPenaltyShare = serverFlow > 0 ? (flowVal / serverFlow) * serverPenaltyTotal : 0;
      
      const effectiveTotalCost = baseTransitCost + loadPenaltyShare;
      const effectiveUnitCost = flowVal > 0 ? (effectiveTotalCost / flowVal) : baseUnitCost;
      computedTotalCost += effectiveTotalCost;

      return {
        ...a,
        flowVal,
        baseUnitCost,
        serverTierPenaltyPerReq: flowVal > 0 ? (loadPenaltyShare / flowVal) : 0,
        effectiveUnitCost,
        effectiveTotalCost
      };
    });

    const authoritativeTotalCost = routing.totalRoutingCost != null && routing.totalRoutingCost > 0
      ? Number(routing.totalRoutingCost)
      : computedTotalCost;

    const computedTotalRouted = processedAllocs.reduce((sum, a) => sum + a.flowVal, 0);
    const originRouted = processedAllocs.filter(a => a.to.includes('Origin')).reduce((sum, a) => sum + a.flowVal, 0);
    const edgeRouted = computedTotalRouted - originRouted;

    // Final KPI cards
    const totalRoutedElem = document.getElementById('inspectKpiTotalRouted');
    if (totalRoutedElem) totalRoutedElem.textContent = `${Math.round(computedTotalRouted).toLocaleString()} req/s`;

    const edgeRoutedElem = document.getElementById('inspectKpiEdgeTraffic');
    if (edgeRoutedElem) edgeRoutedElem.textContent = `${Math.round(edgeRouted).toLocaleString()} req/s`;

    const originElem = document.getElementById('inspectKpiOriginTraffic');
    if (originElem) {
      originElem.textContent = `${Math.round(originRouted).toLocaleString()} req/s`;
      originElem.style.color = originRouted > 0 ? 'var(--accent-rose)' : 'var(--accent-emerald)';
    }

    const costElem = document.getElementById('inspectKpiRoutingCost');
    if (costElem) costElem.textContent = `${authoritativeTotalCost.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} pts`;

    const latElem = document.getElementById('inspectKpiAvgLatency');
    if (latElem) latElem.textContent = `${(routing.averageLatencyMs || 0).toFixed(2)} ms`;

    // Allocation Table
    const tbody = document.getElementById('inspectAllocationsTableBody');
    if (tbody) {
      tbody.innerHTML = '';

      if (processedAllocs.length === 0) {
        tbody.innerHTML = '<tr><td colspan="5" style="text-align:center; padding:16px; color:var(--text-muted);">No active allocations.</td></tr>';
      } else {
        processedAllocs.forEach(a => {
          const row = document.createElement('tr');
          const isOrigin = a.to.includes('Origin');
          const breakdownTitle = `Exact formula: ${Math.round(a.flowVal).toLocaleString()} req/s × ${a.effectiveUnitCost.toFixed(4)} pts/req = ${a.effectiveTotalCost.toFixed(1)} pts [Base Link: ${a.baseUnitCost.toFixed(2)} pts/req + Server Load Tier: ${a.serverTierPenaltyPerReq.toFixed(4)} pts/req]`;
          row.innerHTML = `
            <td style="font-weight:600; color:var(--text-primary);">${a.from}</td>
            <td>
              <span class="badge ${isOrigin ? 'badge-rose' : 'badge-blue'}">
                ${a.to}
              </span>
            </td>
            <td style="font-family:var(--font-mono); font-weight:600;">${Math.round(a.flowVal).toLocaleString()} req/s</td>
            <td style="font-family:var(--font-mono);" title="${breakdownTitle}">
              <span style="font-weight:600; color:var(--text-primary);">${a.effectiveUnitCost.toFixed(4)}</span> <span style="font-size:0.7rem; color:var(--text-muted);">pts/req</span>
              <div style="font-size:0.65rem; color:var(--text-muted); font-family:var(--font-mono); margin-top:1px;">
                (${a.baseUnitCost.toFixed(2)} link + ${a.serverTierPenaltyPerReq.toFixed(4)} tier)
              </div>
            </td>
            <td style="font-family:var(--font-mono); color:var(--accent-emerald); font-weight:700;">${a.effectiveTotalCost.toFixed(1)} pts</td>
          `;
          tbody.appendChild(row);
        });

        // Append Authoritative Total Row
        const avgCostPerReq = computedTotalRouted > 0 ? (authoritativeTotalCost / computedTotalRouted) : 0;
        const tfootRow = document.createElement('tr');
        tfootRow.style.background = 'rgba(0, 217, 255, 0.05)';
        tfootRow.style.borderTop = '2px solid var(--border-subtle)';
        tfootRow.innerHTML = `
          <td colspan="2" style="font-weight:700; color:var(--text-primary);">Total Converged Allocation</td>
          <td style="font-family:var(--font-mono); font-weight:700; color:var(--text-primary);">${Math.round(computedTotalRouted).toLocaleString()} req/s</td>
          <td style="font-family:var(--font-mono); font-weight:600; color:var(--text-secondary);">${avgCostPerReq.toFixed(4)} pts/req (weighted avg)</td>
          <td style="font-family:var(--font-mono); font-weight:700; color:var(--accent-emerald);">${authoritativeTotalCost.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} pts</td>
        `;
        tbody.appendChild(tfootRow);

        // Explanatory footnote reconciling Base Route Cost vs Effective Cost & Precision Note
        const noteRow = document.createElement('tr');
        noteRow.innerHTML = `
          <td colspan="5" style="font-size:0.68rem; color:var(--text-muted); padding:6px 12px; background:transparent; border-top:1px dashed var(--border-subtle); line-height:1.45;">
            * <strong>Precision Note:</strong> Displayed values are rounded for readability. Totals are calculated using full-precision values.
            &bull; <strong>Effective Unit Cost Reconciliation:</strong> Combines static Base Route Cost <code>C = &alpha;L + &beta;B + (1-H)M</code> with dynamic progressive server load-tier penalties (+5 to +15 pts) encoded directly into graph load bands. Multiplicative reproducibility: <code>Allocated Flow &times; Effective Unit Cost = Total Cost Score</code>.
          </td>
        `;
        tbody.appendChild(noteRow);
      }
    }

    // Explanation Box
    const explanationBox = document.getElementById('inspectExplanationText');
    if (explanationBox) {
      const exp = (this.currentTrace && this.currentTrace.finalExplanation) || routing.explanation || 'Optimal allocation achieved.';
      explanationBox.textContent = exp;
    }
  }
};

