/**
 * API Service Module
 * Handles all async communication with the FastAPI backend.
 */

const API_BASE = ''; // Same-origin relative paths

export const ApiService = {
  // Connection state callback
  onStatusChange: null,

  async request(endpoint, options = {}) {
    try {
      const response = await fetch(`${API_BASE}${endpoint}`, {
        headers: {
          'Content-Type': 'application/json',
          ...options.headers,
        },
        ...options,
      });

      if (!response.ok) {
        const errorText = await response.text();
        throw new Error(`API error ${response.status}: ${errorText}`);
      }

      if (this.onStatusChange) this.onStatusChange(true);
      return await response.json();
    } catch (err) {
      if (this.onStatusChange) this.onStatusChange(false, err.message);
      console.error(`[API Error] ${endpoint}:`, err);
      throw err;
    }
  },

  // Endpoints
  async getHealth() {
    return this.request('/api/health');
  },

  async getNetwork() {
    return this.request('/api/network');
  },









  // Live Simulation Controls
  async liveStart(mode = 'normal', speed = 1.0, strategy = 'Min-Cost Max-Flow', seed = 42) {
    return this.request('/api/live/start', {
      method: 'POST',
      body: JSON.stringify({ mode, speed, strategy, seed }),
    });
  },

  async livePause() {
    return this.request('/api/live/pause', { method: 'POST' });
  },

  async liveResume() {
    return this.request('/api/live/resume', { method: 'POST' });
  },

  async liveReset() {
    return this.request('/api/live/reset', { method: 'POST' });
  },

  async liveStep() {
    return this.request('/api/live/step', { method: 'POST' });
  },

  async liveConfig(config) {
    return this.request('/api/live/config', {
      method: 'POST',
      body: JSON.stringify(config),
    });
  },

  async liveInject(eventType, target, value = 1.5) {
    return this.request('/api/live/inject', {
      method: 'POST',
      body: JSON.stringify({ event_type: eventType, target, value }),
    });
  },

  // Routing Decision Inspector
  async getScenarios() {
    return this.request('/api/live/scenarios');
  },

  async startScenario(scenario) {
    return this.request('/api/live/scenario', {
      method: 'POST',
      body: JSON.stringify({ scenario }),
    });
  },

  async benchmarkSnapshot(tick = null) {
    return this.request(`/api/inspector/benchmark${tick !== null && tick !== undefined ? `?tick=${tick}` : ''}`);
  },

  async getInspectorHistory() {
    return this.request('/api/inspector/history');
  },

  async getInspectorSnapshot(tick) {
    return this.request(`/api/inspector/snapshot/${tick}`);
  },

  async getInspectorLatest() {
    return this.request('/api/inspector/latest');
  },

  async replayInspector(tick, strategy, demands = null, failedServers = null, congestion = null) {
    return this.request('/api/inspector/replay', {
      method: 'POST',
      body: JSON.stringify({
        tick,
        strategy,
        demands,
        failed_servers: failedServers,
        congestion
      }),
    });
  }
};
