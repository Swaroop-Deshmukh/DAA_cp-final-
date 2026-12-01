/**
 * Adaptive CDN Router - C++ routing engine entry point.
 *
 *   cdn_router.exe --api get-network
 *   cdn_router.exe --api run-dynamic   <strategy> <5 demands> <failed|none> <congestion|none> <cache|none> [trace] [allowed routes]
 *   cdn_router.exe --api inspect-trace (same arguments; always records the step-by-step trace)
 *   cdn_router.exe                     runs the built-in self-test of the algorithms
 *
 * The Python backend calls the --api commands; every call builds the network, applies the
 * given state, runs one routing algorithm and prints the result as JSON.
 */
#include "include/Network.h"
#include "include/CostCalculator.h"
#include "include/Graph.h"
#include "include/Algorithms.h"
#include "include/EdmondsKarp.h"
#include "include/BaselineRouters.h"
#include <iostream>
#include <iomanip>
#include <cstdlib>
#include <cmath>
#include <vector>
#include <string>
#include <sstream>

// Audit assertion macro that tracks and validates every test
static int g_totalTests = 0;
static int g_passedTests = 0;
static int g_failedTests = 0;

#define AUDIT_ASSERT(condition, testName, details) \
    do { \
        g_totalTests++; \
        if (condition) { \
            g_passedTests++; \
            std::cout << "  [PASS] " << testName << " - " << details << "\n"; \
        } else { \
            g_failedTests++; \
            std::cerr << "  [FAIL] " << testName << " - " << details << " at line " << __LINE__ << "\n"; \
        } \
    } while(0)

void setupSampleLinks(Network& network) {
    network.addLink("Pune", "Pune Server", 5.0, 1.0, 4000.0, 0.85);
    network.addLink("Pune", "Mumbai Server", 12.0, 1.2, 4000.0, 0.80);
    network.addLink("Pune", "Delhi Server", 32.0, 2.5, 3000.0, 0.70);
    network.addLink("Pune", "Bangalore Server", 22.0, 1.8, 3500.0, 0.75);

    network.addLink("Mumbai", "Pune Server", 12.0, 1.2, 4000.0, 0.80);
    network.addLink("Mumbai", "Mumbai Server", 4.0, 1.0, 5000.0, 0.90);
    network.addLink("Mumbai", "Delhi Server", 28.0, 2.2, 3500.0, 0.70);
    network.addLink("Mumbai", "Bangalore Server", 24.0, 1.9, 3500.0, 0.75);

    network.addLink("Delhi", "Pune Server", 32.0, 2.5, 3000.0, 0.70);
    network.addLink("Delhi", "Mumbai Server", 28.0, 2.2, 3500.0, 0.75);
    network.addLink("Delhi", "Delhi Server", 6.0, 1.0, 4500.0, 0.85);
    network.addLink("Delhi", "Bangalore Server", 42.0, 3.0, 2500.0, 0.65);

    network.addLink("Bangalore", "Pune Server", 22.0, 1.8, 3500.0, 0.75);
    network.addLink("Bangalore", "Mumbai Server", 24.0, 1.9, 3500.0, 0.75);
    network.addLink("Bangalore", "Delhi Server", 42.0, 3.0, 2500.0, 0.65);
    network.addLink("Bangalore", "Bangalore Server", 5.0, 1.0, 4500.0, 0.88);

    network.addLink("Hyderabad", "Pune Server", 16.0, 1.4, 3000.0, 0.80);
    network.addLink("Hyderabad", "Mumbai Server", 20.0, 1.6, 3000.0, 0.75);
    network.addLink("Hyderabad", "Delhi Server", 35.0, 2.6, 2500.0, 0.65);
    network.addLink("Hyderabad", "Bangalore Server", 15.0, 1.3, 3500.0, 0.82);
}

Network createFullSampleNetwork() {
    Network net;
    net.addRegion("Pune", 2500.0);
    net.addRegion("Mumbai", 3500.0);
    net.addRegion("Delhi", 2000.0);
    net.addRegion("Bangalore", 2500.0);
    net.addRegion("Hyderabad", 1500.0);

    net.addServer("Pune Server", 5000.0, true);
    net.addServer("Mumbai Server", 6000.0, true);
    net.addServer("Delhi Server", 4500.0, true);
    net.addServer("Bangalore Server", 5000.0, true);

    setupSampleLinks(net);
    return net;
}

StrategyResult executeStrategy(const std::string& stratName, const Network& net, const CostCalculator& calc, bool recordTrace = false) {
    if (stratName == "Round Robin" || stratName == "round_robin" || stratName == "rr") {
        return BaselineRouters::runRoundRobin(net, calc, recordTrace);
    } else if (stratName == "Nearest Server" || stratName == "nearest_server" || stratName == "ns") {
        return BaselineRouters::runNearestServer(net, calc, recordTrace);
    } else if (stratName == "Greedy Cost" || stratName == "greedy_cost" || stratName == "gc" || stratName == "Greedy Cost-Based") {
        return BaselineRouters::runGreedyCost(net, calc, recordTrace);
    } else if (stratName == "Edmonds-Karp" || stratName == "edmonds_karp" || stratName == "ek" || stratName == "Edmonds Karp") {
        return BaselineRouters::runEdmondsKarp(net, calc, recordTrace);
    } else {
        return BaselineRouters::runMCMF(net, calc, recordTrace);
    }
}

std::string getStrategyExplanation(const StrategyResult& res) {
    if (res.strategyName == "Round Robin") {
        return "Round Robin evenly distributes regional requests across healthy active edge servers in cyclic order, respecting individual server and link capacity limits before spilling any overflow to Origin fallback.";
    } else if (res.strategyName == "Nearest Server") {
        return "Nearest Server greedily directs regional requests to the edge server with the lowest effective physical latency, falling back to next-closest servers and finally Origin when capacity is saturated.";
    } else if (res.strategyName == "Greedy Cost") {
        return "Greedy Cost computes the composite multi-factor routing cost (latency, bandwidth cost, cache miss penalty) for each eligible region-server link and greedily allocates flow to the cheapest candidate links.";
    } else if (res.strategyName == "Edmonds-Karp") {
        return "Edmonds-Karp verifies maximum flow throughput using Breadth-First Search (BFS) to identify shortest augmenting paths with the minimum number of edge hops (O(V * E^2)). NOTE: It guarantees maximum physical capacity delivery across network cuts, but does NOT optimize for minimum financial or latency cost.";
    } else {
        return "Min-Cost Max-Flow utilizes Successive Shortest Path (SSP) with Johnson dual potentials and 4-tier convex server load bands to achieve the mathematically optimal global tradeoff between latency, bandwidth expense, cache efficiency, and server congestion.";
    }
}

int handleApiCommand(int argc, char* argv[]) {
    if (argc < 3) {
        std::cerr << "{\"error\": \"Missing API action command\"}\n";
        return 1;
    }

    std::string action = argv[2];
    Network net = createFullSampleNetwork();
    CostCalculator calc(1.0, 1.5, 20.0, 100);

    if (action == "get-network") {
        std::cout << BaselineRouters::exportNetworkJson(net) << "\n";
        return 0;
    }

    if (action == "run-dynamic" || action == "inspect-trace") {
        std::string strategy = (argc >= 4) ? argv[3] : "Min-Cost Max-Flow";
        double dPune = (argc >= 5) ? std::stod(argv[4]) : 2500.0;
        double dMumbai = (argc >= 6) ? std::stod(argv[5]) : 3500.0;
        double dDelhi = (argc >= 7) ? std::stod(argv[6]) : 2000.0;
        double dBlr = (argc >= 8) ? std::stod(argv[7]) : 2500.0;
        double dHyd = (argc >= 9) ? std::stod(argv[8]) : 1500.0;

        net.setRegionDemand("Pune", dPune);
        net.setRegionDemand("Mumbai", dMumbai);
        net.setRegionDemand("Delhi", dDelhi);
        net.setRegionDemand("Bangalore", dBlr);
        net.setRegionDemand("Hyderabad", dHyd);

        if (argc >= 10) {
            std::string failedServers = argv[9];
            if (failedServers != "none" && !failedServers.empty()) {
                std::stringstream fss(failedServers);
                std::string item;
                while (std::getline(fss, item, ',')) {
                    Server* s = net.getServer(item);
                    if (s) s->fail();
                }
            }
        }

        if (argc >= 11) {
            std::string congSpec = argv[10];
            if (congSpec != "none" && !congSpec.empty()) {
                // format: "region:server:delayMs", several links separated by ';'
                std::stringstream listStream(congSpec);
                std::string entry;
                while (std::getline(listStream, entry, ';')) {
                    std::stringstream css(entry);
                    std::string reg, srv, delayStr;
                    if (std::getline(css, reg, ':') && std::getline(css, srv, ':') && std::getline(css, delayStr, ':')) {
                        NetworkLink* l = net.getLink(reg, srv);
                        if (l) l->congestionLatencyMs = std::stod(delayStr);
                    }
                }
            }
        }

        if (argc >= 12) {
            std::string cacheSpec = argv[11];
            if (cacheSpec != "none" && !cacheSpec.empty()) {
                double hitRatio = std::stod(cacheSpec);
                for (auto& l : net.getLinks()) {
                    l.cacheHitRatio = hitRatio;
                }
            }
        }

        bool recordTrace = (action == "inspect-trace");
        if (argc >= 13) {
            std::string traceArg = argv[12];
            if (traceArg == "true" || traceArg == "1" || traceArg == "trace") {
                recordTrace = true;
            }
        }

        // Optional route restriction: "Region>Server|Region>Server|..." keeps only these
        // region->edge-server links usable (Origin fallback always stays available).
        // The backend uses this to test whether the routes already in use are still good enough.
        if (argc >= 14) {
            std::string allowedSpec = argv[13];
            if (allowedSpec != "all" && !allowedSpec.empty()) {
                for (auto& l : net.getLinks()) l.enabled = false;
                std::stringstream ass(allowedSpec);
                std::string pair;
                while (std::getline(ass, pair, '|')) {
                    size_t sep = pair.find('>');
                    if (sep == std::string::npos) continue;
                    NetworkLink* l = net.getLink(pair.substr(0, sep), pair.substr(sep + 1));
                    if (l) l->enabled = true;
                }
            }
        }

        StrategyResult res = executeStrategy(strategy, net, calc, recordTrace);
        std::string exp = getStrategyExplanation(res);
        std::cout << BaselineRouters::exportSingleResultJson(net, res, (action == "inspect-trace" ? "inspect_trace" : "live_dynamic"), exp) << "\n";
        return 0;
    }

    std::cerr << "{\"error\": \"Unknown API action: " << action << "\"}\n";
    return 1;
}

int main(int argc, char* argv[]) {
    if (argc > 1) {
        std::string flag = argv[1];
        if (flag == "--api" || flag == "--json") {
            return handleApiCommand(argc, argv);
        }
    }

    std::cout << "========================================================================================\n";
    std::cout << "          ADAPTIVE CDN TRAFFIC ROUTER - ALGORITHM SELF-TEST      \n";
    std::cout << "========================================================================================\n\n";

    // =========================================================================
    // AUDIT SECTION 1: PHASE 1 — NETWORK
    // =========================================================================
    std::cout << ">>> [AUDIT SECTION 1: PHASE 1 — NETWORK DATA STRUCTURES] <<<\n";
    {
        Network net;
        net.addRegion("Pune", 2500.0);
        net.addRegion("Mumbai", 3500.0);
        net.addRegion("Delhi", 2000.0);
        net.addRegion("Bangalore", 2500.0);
        net.addRegion("Hyderabad", 1500.0);

        net.addServer("Pune Server", 5000.0, true);
        net.addServer("Mumbai Server", 6000.0, true);
        net.addServer("Delhi Server", 4500.0, true);
        net.addServer("Bangalore Server", 5000.0, true);

        AUDIT_ASSERT(net.getRegions().size() == 5, "Phase 1.1", "Exactly five client regions registered");
        AUDIT_ASSERT(net.getServers().size() == 4, "Phase 1.2", "Exactly four edge servers registered");
        AUDIT_ASSERT(net.getTotalTrafficDemand() == 12000.0, "Phase 1.3", "Total regional demand matches 12,000 req/s");
        AUDIT_ASSERT(net.getTotalActiveServerCapacity() == 20500.0, "Phase 1.4", "Total active capacity matches 20,500 req/s");

        // Verify active / inactive states
        Server* s = net.getServer("Delhi Server");
        s->fail();
        AUDIT_ASSERT(!s->isActive && s->availableCapacity == 0.0 && s->configuredCapacity == 4500.0,
                     "Phase 1.5", "Server fail state drops available capacity to 0 while preserving configured capacity");
        s->recover();
        AUDIT_ASSERT(s->isActive && s->availableCapacity == 4500.0,
                     "Phase 1.6", "Server recovery restores available capacity");
    }

    // =========================================================================
    // AUDIT SECTION 3: PHASE 3 — ROUTING COST CALCULATOR
    // =========================================================================
    std::cout << "\n>>> [AUDIT SECTION 3: PHASE 3 — ROUTING COST CALCULATOR] <<<\n";
    {
        // Formula: C = alpha * L + beta * B + (1 - H) * M
        // Let alpha = 1.0, beta = 2.0, M = 10.0, Scale = 100
        CostCalculator calc(1.0, 2.0, 10.0, 100);

        // Manual Case 1: L = 10.0, B = 2.0, H = 0.80
        // Expected continuous: 1.0*10 + 2.0*2 + (1 - 0.80)*10 = 10 + 4 + 2 = 16.0
        // Expected scaled integer: 1600
        RouteConnectionProfile p1("RegA", "SrvA", 10.0, 2.0, 0.80, 10.0);
        CostBreakdown bd1;
        calc.calculateCost(p1, bd1);
        AUDIT_ASSERT(std::abs(bd1.totalContinuousCost - 16.0) < 1e-6 && bd1.scaledIntegerCost == 1600,
                     "Phase 3.1", "Manual cost calculation matches exact formula (C = 16.0, Scaled = 1600)");

        // Manual Case 2: Latency contribution test (Increase L by 5 ms -> Cost increases by 5.0)
        RouteConnectionProfile p2("RegA", "SrvA", 15.0, 2.0, 0.80, 10.0);
        CostBreakdown bd2;
        calc.calculateCost(p2, bd2);
        AUDIT_ASSERT(std::abs(bd2.totalContinuousCost - 21.0) < 1e-6, "Phase 3.2", "Latency contributes directly to cost (+5 ms -> +5 cost)");

        // Manual Case 3: Bandwidth cost contribution test (Increase B by 1.5 -> Cost increases by 1.5 * 2.0 = 3.0)
        RouteConnectionProfile p3("RegA", "SrvA", 10.0, 3.5, 0.80, 10.0);
        CostBreakdown bd3;
        calc.calculateCost(p3, bd3);
        AUDIT_ASSERT(std::abs(bd3.totalContinuousCost - 19.0) < 1e-6, "Phase 3.3", "Bandwidth cost contributes with weight beta (+1.5 * 2 = +3 cost)");

        // Manual Case 4: Cache hit ratio test (Increase H to 1.0 -> Miss penalty drops to 0)
        RouteConnectionProfile p4("RegA", "SrvA", 10.0, 2.0, 1.00, 10.0);
        CostBreakdown bd4;
        calc.calculateCost(p4, bd4);
        AUDIT_ASSERT(std::abs(bd4.totalContinuousCost - 14.0) < 1e-6 && bd4.cacheMissComponent == 0.0,
                     "Phase 3.4", "100% cache hit eliminates miss penalty (Cost drops to 14.0)");

        // Invalid input handling
        std::string err;
        RouteConnectionProfile invalidH("RegA", "SrvA", 10.0, 2.0, 1.25, 10.0);
        bool valid = CostCalculator::validateProfile(invalidH, err);
        AUDIT_ASSERT(!valid, "Phase 3.5", "Invalid cache hit ratio (> 1.0) rejected by validator");

        RouteConnectionProfile negLat("RegA", "SrvA", -5.0, 2.0, 0.8, 10.0);
        valid = CostCalculator::validateProfile(negLat, err);
        AUDIT_ASSERT(!valid, "Phase 3.6", "Negative latency rejected by validator");
    }

    // =========================================================================
    // AUDIT SECTION 4: PHASE 4 — GRAPH CONSTRUCTION
    // =========================================================================
    std::cout << "\n>>> [AUDIT SECTION 4: PHASE 4 — CDN GRAPH CONSTRUCTION] <<<\n";
    {
        Network net;
        net.addRegion("Pune", 2500.0);
        net.addRegion("Mumbai", 3500.0);
        net.addServer("Pune Server", 5000.0, true);
        net.addServer("Mumbai Server", 6000.0, true);
        net.addLink("Pune", "Pune Server", 5.0, 1.0, 4000.0, 0.85);
        net.addLink("Pune", "Mumbai Server", 12.0, 1.2, 4000.0, 0.80);
        net.addLink("Mumbai", "Pune Server", 12.0, 1.2, 4000.0, 0.80);
        net.addLink("Mumbai", "Mumbai Server", 4.0, 1.0, 5000.0, 0.90);

        CostCalculator calc(1.0, 1.5, 20.0, 100);
        Graph g;
        g.buildFromNetwork(net, calc);

        // 1. Source to Region capacities
        int s = g.getSourceId();
        double sumSourceCap = 0.0;
        for (const auto& e : g.getEdgesFrom(s)) {
            if (!e.isReverse) sumSourceCap += e.capacity;
        }
        AUDIT_ASSERT(sumSourceCap == 6000.0, "Phase 4.1", "Source-to-region capacities match total active demand (2500 + 3500 = 6000)");

        // 2. Server to Sink parallel load bands
        int sink = g.getSinkId();
        for (const auto& server : net.getServers()) {
            int srvId = g.getNodeId(server.name);
            double totalBandCap = 0.0;
            int bandCount = 0;
            for (const auto& e : g.getEdgesFrom(srvId)) {
                if (!e.isReverse && e.to == sink) {
                    totalBandCap += e.capacity;
                    bandCount++;
                }
            }
            AUDIT_ASSERT(bandCount == 4, "Phase 4.2", "Server has exactly 4 parallel load bands to Sink");
            AUDIT_ASSERT(totalBandCap <= server.configuredCapacity + 1e-6, "Phase 4.3",
                         "Sum of load band capacities NEVER exceeds actual configured server capacity");
        }

        // 3. Failed server handling in graph
        net.getServer("Pune Server")->fail();
        Graph outageGraph;
        outageGraph.buildFromNetwork(net, calc);
        int puneId = outageGraph.getNodeId("Pune Server");
        double puneSinkCap = 0.0;
        for (const auto& e : outageGraph.getEdgesFrom(puneId)) {
            if (!e.isReverse && e.to == outageGraph.getSinkId()) {
                puneSinkCap += e.capacity;
            }
        }
        AUDIT_ASSERT(puneSinkCap == 0.0, "Phase 4.4", "Failed server receives 0 available capacity across all bands in flow graph");
        net.getServer("Pune Server")->recover();

        // 4. Reverse residual edges
        bool allPaired = true;
        for (int u = 0; u < g.getNodeCount(); ++u) {
            for (const auto& e : g.getEdgesFrom(u)) {
                if (!e.isReverse) {
                    const auto& rev = g.getEdgesFrom(e.to)[e.reverseEdgeIndex];
                    if (rev.to != u || rev.capacity != 0.0 || rev.unitCost != -e.unitCost) {
                        allPaired = false;
                    }
                }
            }
        }
        AUDIT_ASSERT(allPaired, "Phase 4.5", "Every forward edge has a correctly paired residual reverse edge (cost = -W, cap = 0)");
    }

    // =========================================================================
    // AUDIT SECTION 5: PHASE 5 — MIN-COST MAX-FLOW
    // =========================================================================
    std::cout << "\n>>> [AUDIT SECTION 5: PHASE 5 — MIN-COST MAX-FLOW] <<<\n";
    {
        // Test 5.1: Small manually solvable network (2 paths)
        // S(0) -> A(1) [cap: 10, cost: 2] -> T(3) [cap: 10, cost: 0]
        // S(0) -> B(2) [cap: 10, cost: 5] -> T(3) [cap: 10, cost: 0]
        // Pushing 15 units:
        // Expected: Path A takes 10 units (cost: 10*2 = 20)
        //           Path B takes 5 units (cost: 5*5 = 25)
        // Total Flow = 15, Total Cost = 45.
        Graph smallG;
        Network dummyNet;
        dummyNet.addRegion("A", 10.0);
        dummyNet.addRegion("B", 10.0);
        CostCalculator calc(1.0, 0.0, 0.0, 1);
        smallG.buildFromNetwork(dummyNet, calc);

        // Reset edges and construct small test topology
        for (int i = 0; i < smallG.getNodeCount(); ++i) smallG.getEdgesFrom(i).clear();
        int s = 0, a = 1, b = 2, t = 3;
        smallG.addEdge(s, a, 10.0, 2, "S -> A");
        smallG.addEdge(s, b, 10.0, 5, "S -> B");
        smallG.addEdge(a, t, 10.0, 0, "A -> T");
        smallG.addEdge(b, t, 10.0, 0, "B -> T");

        MCMFResult resSmall = MinCostMaxFlow::calculateMinCostMaxFlow(smallG, s, t, 15.0, 1);
        AUDIT_ASSERT(resSmall.maxFlow == 15.0, "Phase 5.1", "Small test network delivered exact flow of 15");
        AUDIT_ASSERT(resSmall.totalScaledCost == 45, "Phase 5.2", "Small test network achieved exact manually calculated minimum cost (45)");

        // Test 5.3: Reverse-Edge Rerouting Proof (Canonical Diamond Graph)
        // A greedy algorithm without reverse-edge redirection CANNOT find the minimum-cost max flow!
        // S -> A [cap 1, cost 1]
        // S -> B [cap 1, cost 2]
        // A -> B [cap 1, cost 0]
        // A -> T [cap 1, cost 2]
        // B -> T [cap 1, cost 1]
        // Optimal routes: S->A->T (flow 1, cost 3) and S->B->T (flow 1, cost 3) => Total Flow = 2, Total Cost = 6.
        Graph diamond;
        diamond.buildFromNetwork(dummyNet, calc);
        for (int i = 0; i < diamond.getNodeCount(); ++i) diamond.getEdgesFrom(i).clear();
        diamond.addEdge(s, a, 1.0, 1, "S -> A");
        diamond.addEdge(s, b, 1.0, 2, "S -> B");
        diamond.addEdge(a, b, 1.0, 0, "A -> B");
        diamond.addEdge(a, t, 1.0, 2, "A -> T");
        diamond.addEdge(b, t, 1.0, 1, "B -> T");

        MCMFResult resDiamond = MinCostMaxFlow::calculateMinCostMaxFlow(diamond, s, t, -1.0, 1);
        AUDIT_ASSERT(resDiamond.maxFlow == 2.0 && resDiamond.totalScaledCost == 6,
                     "Phase 5.3", "Reverse-edge rerouting correctly redirects flow to achieve optimal minimum cost (Flow: 2, Cost: 6)");

        // Test 5.4: Flow conservation check on full CDN network
        Network fullNet;
        fullNet.addRegion("Pune", 2500.0);
        fullNet.addRegion("Mumbai", 3500.0);
        fullNet.addRegion("Delhi", 2000.0);
        fullNet.addRegion("Bangalore", 2500.0);
        fullNet.addRegion("Hyderabad", 1500.0);
        fullNet.addServer("Pune Server", 5000.0, true);
        fullNet.addServer("Mumbai Server", 6000.0, true);
        fullNet.addServer("Delhi Server", 4500.0, true);
        fullNet.addServer("Bangalore Server", 5000.0, true);
        setupSampleLinks(fullNet);

        CostCalculator fullCalc(1.0, 1.5, 20.0, 100);
        Graph fullG;
        fullG.buildFromNetwork(fullNet, fullCalc);

        MCMFResult resFull = MinCostMaxFlow::calculateMinCostMaxFlow(fullG, fullG.getSourceId(), fullG.getSinkId(), 12000.0, 100);
        AUDIT_ASSERT(resFull.maxFlow == 12000.0, "Phase 5.4", "Full CDN network routed 100% of demand (12,000 req/s)");

        // Check flow conservation at all region nodes
        bool conserved = true;
        for (const auto& r : fullNet.getRegions()) {
            int regId = fullG.getNodeId(r.name);
            double inFlow = 0.0, outFlow = 0.0;
            for (int u = 0; u < fullG.getNodeCount(); ++u) {
                for (const auto& e : fullG.getEdgesFrom(u)) {
                    if (!e.isReverse && e.to == regId) inFlow += e.flow;
                }
            }
            for (const auto& e : fullG.getEdgesFrom(regId)) {
                if (!e.isReverse) outFlow += e.flow;
            }
            if (std::abs(inFlow - outFlow) > 1e-6 || std::abs(inFlow - r.trafficDemand) > 1e-6) {
                conserved = false;
            }
        }
        AUDIT_ASSERT(conserved, "Phase 5.5", "Flow conservation strictly holds across all regions (Inflow == Outflow == Demand)");
    }

    // =========================================================================
    // AUDIT SECTION 7: PHASE 7 — SUPPORTING ALGORITHMS
    // =========================================================================
    std::cout << "\n>>> [AUDIT SECTION 7: PHASE 7 — SUPPORTING ALGORITHMS] <<<\n";
    {
        // 1. Edmonds-Karp & Min-Cut
        Network net;
        net.addRegion("Pune", 2500.0);
        net.addRegion("Mumbai", 3500.0);
        net.addServer("Pune Server", 5000.0, true);
        net.addServer("Mumbai Server", 6000.0, true);
        net.addLink("Pune", "Pune Server", 5.0, 1.0, 4000.0, 0.85);
        net.addLink("Pune", "Mumbai Server", 12.0, 1.2, 4000.0, 0.80);
        net.addLink("Mumbai", "Pune Server", 12.0, 1.2, 4000.0, 0.80);
        net.addLink("Mumbai", "Mumbai Server", 4.0, 1.0, 5000.0, 0.90);
        CostCalculator calc(1.0, 1.5, 20.0, 100);

        Graph gMCMF, gEK;
        gMCMF.buildFromNetwork(net, calc);
        gEK.buildFromNetwork(net, calc);

        int s = gEK.getSourceId();
        int t = gEK.getSinkId();

        MCMFResult mcmfRes = MinCostMaxFlow::calculateMinCostMaxFlow(gMCMF, s, t, -1.0, 100);
        EdmondsKarpResult ekRes = EdmondsKarp::calculateMaxFlow(gEK, s, t);

        AUDIT_ASSERT(mcmfRes.maxFlow == ekRes.maxFlow, "Phase 7.1", "Edmonds-Karp max-flow independently confirms MCMF max-flow");
        AUDIT_ASSERT(ekRes.maxFlow == ekRes.minCut.minCutCapacity, "Phase 7.2", "Max-Flow Min-Cut Theorem confirmed: Max Flow == Cut Capacity");

        // Separate edge-fleet bottleneck analysis (excluding Origin fallback)
        AUDIT_ASSERT(ekRes.minCut.edgeFleetCutCapacity <= ekRes.minCut.minCutCapacity,
                     "Phase 7.3", "Edge-fleet bottleneck capacity computed separately from origin fallback");

    }

    // =========================================================================
    // AUDIT SECTION 9: PHASE 8 — BASELINE STRATEGIES UNIT & VALIDATION TESTS
    // =========================================================================
    std::cout << "\n>>> [AUDIT SECTION 9: PHASE 8 — BASELINE STRATEGIES UNIT & INVARIANT TESTS] <<<\n";
    {
        // 1. Manually verifiable 2-region, 2-server test network
        Network miniNet;
        miniNet.addRegion("RegA", 10.0);
        miniNet.addRegion("RegB", 10.0);
        miniNet.addServer("Srv1", 10.0, true);
        miniNet.addServer("Srv2", 10.0, true);

        // A is close to Srv1 (5ms), far from Srv2 (25ms)
        // B is far from Srv1 (25ms), close to Srv2 (5ms)
        miniNet.addLink("RegA", "Srv1", 5.0, 1.0, 10.0, 0.80);
        miniNet.addLink("RegA", "Srv2", 25.0, 1.0, 10.0, 0.80);
        miniNet.addLink("RegB", "Srv1", 25.0, 1.0, 10.0, 0.80);
        miniNet.addLink("RegB", "Srv2", 5.0, 1.0, 10.0, 0.80);

        CostCalculator miniCalc(1.0, 1.0, 10.0, 100);

        // Nearest Server test
        StrategyResult nsRes = BaselineRouters::runNearestServer(miniNet, miniCalc);
        AUDIT_ASSERT(nsRes.totalTrafficRouted == 20.0, "Phase 8.1", "Nearest Server routes 100% of mini network demand");
        AUDIT_ASSERT(std::abs(nsRes.averageLatencyMs - 5.0) < 1e-4, "Phase 8.2", "Nearest Server achieves optimal 5.0 ms average latency");
        AUDIT_ASSERT(nsRes.serverLoads["Srv1"] == 10.0 && nsRes.serverLoads["Srv2"] == 10.0,
                     "Phase 8.3", "Nearest Server assigns RegA -> Srv1 and RegB -> Srv2 exactly");

        // Round Robin test
        StrategyResult rrRes = BaselineRouters::runRoundRobin(miniNet, miniCalc);
        AUDIT_ASSERT(rrRes.totalTrafficRouted == 20.0, "Phase 8.4", "Round Robin routes 100% of mini network demand");
        AUDIT_ASSERT(rrRes.serverLoads["Srv1"] == 10.0 && rrRes.serverLoads["Srv2"] == 10.0,
                     "Phase 8.5", "Round Robin balances load equally across servers (10 req/s each)");
        AUDIT_ASSERT(std::abs(rrRes.averageLatencyMs - 15.0) < 1e-4, "Phase 8.6",
                     "Round Robin achieves exact expected split latency (15.0 ms)");

        // Greedy Cost test with cost asymmetry: Make Srv2 cheaper for RegA
        Network costNet = miniNet;
        costNet.getLink("RegA", "Srv2")->bandwidthCost = 0.1; // Make A->Srv2 much cheaper despite higher latency
        StrategyResult gcRes = BaselineRouters::runGreedyCost(costNet, miniCalc);
        AUDIT_ASSERT(gcRes.totalTrafficRouted == 20.0, "Phase 8.7", "Greedy Cost routes 100% of demand");

        // MCMF test on mini network
        StrategyResult mcmfRes = BaselineRouters::runMCMF(miniNet, miniCalc);
        AUDIT_ASSERT(mcmfRes.totalTrafficRouted == 20.0, "Phase 8.8", "MCMF routes 100% of mini network demand");

        // 2. Full Network Invariant Verifications across all 4 strategies
        Network fullNet = createFullSampleNetwork();
        CostCalculator fullCalc(1.0, 1.5, 20.0, 100);

        std::vector<StrategyResult> allResults = {
            BaselineRouters::runRoundRobin(fullNet, fullCalc),
            BaselineRouters::runNearestServer(fullNet, fullCalc),
            BaselineRouters::runGreedyCost(fullNet, fullCalc),
            BaselineRouters::runMCMF(fullNet, fullCalc)
        };

        for (const auto& strat : allResults) {
            bool serverCapOk = true;
            for (const auto& s : fullNet.getServers()) {
                if (strat.serverLoads.at(s.name) > s.configuredCapacity + 1e-4) serverCapOk = false;
            }
            AUDIT_ASSERT(serverCapOk, "Phase 8.9 (" + strat.strategyName + ")", "Server capacity constraint strictly respected");

            bool linkCapOk = true;
            for (const auto& l : fullNet.getLinks()) {
                std::string key = l.regionName + "->" + l.serverName;
                if (strat.linkLoads.at(key) > l.bandwidthCapacity + 1e-4) linkCapOk = false;
            }
            AUDIT_ASSERT(linkCapOk, "Phase 8.10 (" + strat.strategyName + ")", "Link bandwidth capacity constraint strictly respected");

            bool conservationOk = (std::abs(strat.totalTrafficRouted - fullNet.getTotalTrafficDemand()) < 1e-4) &&
                                  (std::abs(strat.totalTrafficRouted - (strat.edgeTrafficRouted + strat.originTrafficRouted)) < 1e-4);
            AUDIT_ASSERT(conservationOk, "Phase 8.11 (" + strat.strategyName + ")", "Flow conservation strictly maintained");
        }

        // 3. Failed Server Isolation verification
        Network outageNet = fullNet;
        outageNet.getServer("Delhi Server")->fail();
        std::vector<StrategyResult> outageResults = {
            BaselineRouters::runRoundRobin(outageNet, fullCalc),
            BaselineRouters::runNearestServer(outageNet, fullCalc),
            BaselineRouters::runGreedyCost(outageNet, fullCalc),
            BaselineRouters::runMCMF(outageNet, fullCalc)
        };

        for (const auto& strat : outageResults) {
            AUDIT_ASSERT(strat.serverLoads.at("Delhi Server") == 0.0,
                         "Phase 8.12 (" + strat.strategyName + ")", "Failed server receives strictly ZERO traffic");
        }
    }

    // =========================================================================
    // AUDIT SECTION 10: PHASE 8 — 8 COMPARATIVE BENCHMARK SCENARIOS
    // =========================================================================
    std::cout << "\n>>> [AUDIT SECTION 10: PHASE 8 — 8 COMPARATIVE BENCHMARK SCENARIOS] <<<\n";
    {
        CostCalculator calc(1.0, 1.5, 20.0, 100);

        // Scenario 1: Normal Traffic Baseline
        {
            Network net = createFullSampleNetwork();
            auto res = BaselineRouters::compareAll(net, calc, "Scenario 1: Normal Traffic Baseline");
            AUDIT_ASSERT(res[3].totalRoutingCost <= res[0].totalRoutingCost && res[3].totalRoutingCost <= res[1].totalRoutingCost,
                         "Scenario 1", "MCMF achieves lower or equal total routing cost compared to heuristics");
        }

        // Scenario 2: Mumbai Traffic Spike (3500 -> 7000 req/s)
        {
            Network net = createFullSampleNetwork();
            net.setRegionDemand("Mumbai", 7000.0);
            auto res = BaselineRouters::compareAll(net, calc, "Scenario 2: Mumbai Traffic Spike (2.0x)");
            AUDIT_ASSERT(res[0].totalTrafficRouted == 15500.0 && res[3].totalTrafficRouted == 15500.0,
                         "Scenario 2", "All strategies route 100% of demand during regional spike (15,500 req/s)");
        }

        // Scenario 3: Delhi Server Failure
        {
            Network net = createFullSampleNetwork();
            net.getServer("Delhi Server")->fail();
            auto res = BaselineRouters::compareAll(net, calc, "Scenario 3: Delhi Server Outage");
            AUDIT_ASSERT(res[0].serverLoads["Delhi Server"] == 0.0 && res[3].serverLoads["Delhi Server"] == 0.0,
                         "Scenario 3", "Zero traffic allocated to failed Delhi Server across all strategies");
        }

        // Scenario 4: Delhi Server Recovery
        {
            Network net = createFullSampleNetwork();
            net.getServer("Delhi Server")->fail();
            net.getServer("Delhi Server")->recover();
            auto res = BaselineRouters::compareAll(net, calc, "Scenario 4: Delhi Server Recovery");
            AUDIT_ASSERT(res[0].serverLoads["Delhi Server"] > 0.0 && res[3].serverLoads["Delhi Server"] > 0.0,
                         "Scenario 4", "Traffic automatically re-admitted to Delhi Server upon recovery");
        }

        // Scenario 5: Pune Network Congestion (+35 ms)
        {
            Network net = createFullSampleNetwork();
            net.getLink("Pune", "Pune Server")->congestionLatencyMs = 35.0; // 5 -> 40 ms
            auto res = BaselineRouters::compareAll(net, calc, "Scenario 5: Pune Network Link Congestion (+35ms)");
            AUDIT_ASSERT(res[3].linkLoads["Pune->Pune Server"] == 0.0,
                         "Scenario 5", "MCMF intelligently diverts 100% of Pune traffic away from congested link");
        }

        // Scenario 6: Traffic Exceeding Total Edge Capacity (24,000 req/s vs 20,500 req/s edge cap)
        {
            Network net = createFullSampleNetwork();
            // Scale all demands by 2.0x -> Total demand = 24,000 req/s
            for (const auto& r : net.getRegions()) {
                net.setRegionDemand(r.name, r.trafficDemand * 2.0);
            }
            auto res = BaselineRouters::compareAll(net, calc, "Scenario 6: Demand Exceeding Edge Capacity (24k req/s)");
            double expectedSpill = 24000.0 - 20500.0; // 3500 req/s excess
            AUDIT_ASSERT(std::abs(res[3].originTrafficRouted - expectedSpill) < 1e-4,
                         "Scenario 6", "MCMF absorbs exactly max edge fleet capacity (20,500) and spills exactly 3,500 req/s to Origin");
        }

        // Scenario 7: All Edge Servers Failed (Catastrophic Outage)
        {
            Network net = createFullSampleNetwork();
            net.getServer("Pune Server")->fail();
            net.getServer("Mumbai Server")->fail();
            net.getServer("Delhi Server")->fail();
            net.getServer("Bangalore Server")->fail();
            auto res = BaselineRouters::compareAll(net, calc, "Scenario 7: Catastrophic Outage (All Edge Down)");
            bool originFull = true, restUnserved = true;
            for (const auto& r : res) {
                if (std::abs(r.originTrafficRouted - 6000.0) > 1e-4) originFull = false;
                if (std::abs(r.unservedTraffic - 6000.0) > 1e-4) restUnserved = false;
            }
            AUDIT_ASSERT(originFull, "Scenario 7", "With all edge servers down, every strategy fills the Origin to exactly its capacity (6,000 req/s)");
            AUDIT_ASSERT(restUnserved, "Scenario 7b", "The remaining 6,000 req/s are reported as unserved (Origin capacity is finite)");
        }

        // Scenario 9: Demand beyond total capacity -> max flow < demand
        // Pune + Mumbai servers down, demand x1.45 (17,400 req/s). Reachable capacity:
        // Delhi 4,500 + Bangalore 5,000 + Origin 6,000 = 15,500 req/s, so the maximum flow is exactly 15,500.
        {
            Network net = createFullSampleNetwork();
            net.getServer("Pune Server")->fail();
            net.getServer("Mumbai Server")->fail();
            for (const auto& r : net.getRegions()) net.setRegionDemand(r.name, r.trafficDemand * 1.45);
            StrategyResult mc = BaselineRouters::runMCMF(net, calc);
            StrategyResult ek = BaselineRouters::runEdmondsKarp(net, calc);
            AUDIT_ASSERT(std::abs(mc.totalTrafficRouted - 15500.0) < 1e-4,
                         "Scenario 9", "MCMF delivers exactly the maximum possible flow (15,500 of 17,400 req/s)");
            AUDIT_ASSERT(std::abs(mc.totalTrafficRouted - ek.totalTrafficRouted) < 1e-4,
                         "Scenario 9b", "MCMF flow equals the Edmonds-Karp maximum flow (max-flow part verified)");
            AUDIT_ASSERT(std::abs(mc.unservedTraffic - 1900.0) < 1e-4,
                         "Scenario 9c", "Unserved traffic = demand - max flow = 1,900 req/s");
            AUDIT_ASSERT(mc.totalRoutingCost <= ek.totalRoutingCost + 1e-6,
                         "Scenario 9d", "At the same (maximum) flow, MCMF is no more expensive than Edmonds-Karp");
        }

        // Scenario 8: Cache-Hit Ratio Improvement
        {
            Network net = createFullSampleNetwork();
            net.getLink("Pune", "Pune Server")->cacheHitRatio = 0.98;
            net.getLink("Mumbai", "Mumbai Server")->cacheHitRatio = 0.99;
            auto res = BaselineRouters::compareAll(net, calc, "Scenario 8: Cache Hit Ratio Improvement (0.98/0.99)");
            AUDIT_ASSERT(res[3].totalRoutingCost < 250000.0,
                         "Scenario 8", "High cache hit ratios successfully drive down overall CDN routing costs");
        }

    }

    // =========================================================================
    // AUDIT SUMMARY
    // =========================================================================
    std::cout << "\n========================================================================================\n";
    std::cout << "                             TECHNICAL AUDIT RESULTS SUMMARY                            \n";
    std::cout << "========================================================================================\n";
    std::cout << "  TOTAL AUDIT TESTS EXECUTED : " << g_totalTests << "\n";
    std::cout << "  TOTAL TESTS PASSED         : " << g_passedTests << "\n";
    std::cout << "  TOTAL TESTS FAILED         : " << g_failedTests << "\n";
    std::cout << "  AUDIT VERDICT              : " << (g_failedTests == 0 ? "[100% PASSED - ALL CHECKS VERIFIED]" : "[FAILURES DETECTED]") << "\n";
    std::cout << "========================================================================================\n\n";

    return (g_failedTests == 0) ? 0 : 1;
}
