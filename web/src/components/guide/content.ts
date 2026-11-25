export interface Concept {
  id: string;
  title: string;
  lecture: string;
  body: string[];
  formula?: string[];
  where: { label: string; href: string };
  modules: string[];
  owner: string;
}

export interface Group {
  id: string;
  title: string;
  intro: string;
  concepts: Concept[];
}

export const GUIDE: Group[] = [
  {
    id: "foundations",
    title: "Foundations",
    intro: "How work is split across processes and how those processes talk.",
    concepts: [
      {
        id: "parallelism",
        title: "Parallelism",
        lecture: "L1",
        body: [
          "Jobs are CPU-bound and independent, so they can run at the same time. TaskGrid starts one operating-system process per worker; each process gets its own core, so N workers can finish up to N jobs at once.",
          "Processes are used instead of threads because Python's global interpreter lock lets only one thread run Python code at a time inside a process.",
        ],
        where: { label: "Live: worker grid", href: "/" },
        modules: ["engine/worker.py", "engine/scheduler.py"],
        owner: "Zain, Afham",
      },
      {
        id: "message-passing",
        title: "Message passing",
        lecture: "L6",
        body: [
          "Workers share no memory with the scheduler. Every interaction is a small message over a queue: the scheduler sends assign, steal, hang, speed and shutdown; workers reply with ready, heartbeat, started, done, stolen and idle.",
          "Because everything is a message, the same design works across machines: replace the queues with network sockets.",
        ],
        where: { label: "Live: activity feed", href: "/" },
        modules: ["engine/messages.py"],
        owner: "Zain",
      },
      {
        id: "mimd",
        title: "MIMD and multithreading",
        lecture: "L7",
        body: [
          "Each worker runs its own instruction stream on its own data (hash chains on one core, matrix multiply on another): multiple instruction, multiple data.",
          "Inside every worker three threads cooperate: the main thread computes jobs, a receiver thread reads the inbox, and a heartbeat thread reports liveness. The scheduler itself is a thread inside the API process.",
        ],
        where: { label: "Live: worker cards", href: "/" },
        modules: ["engine/worker.py", "engine/fault.py"],
        owner: "Zain, Daniyal",
      },
      {
        id: "heterogeneity",
        title: "Heterogeneity",
        lecture: "L4",
        body: [
          "Real clusters mix fast and slow machines. Each worker has a speed from 0.1 to 1.0; a worker at half speed sleeps after each job for as long as it computed, so it simulates a slower machine without taking CPU from the others.",
        ],
        formula: ["sleep = cpu_ms × (1 / speed − 1)"],
        where: { label: "Live: speed badges and run setup", href: "/" },
        modules: ["engine/worker.py", "engine/workload.py"],
        owner: "Zain",
      },
    ],
  },
  {
    id: "balancing",
    title: "Load balancing",
    intro: "Deciding where each job goes so no worker sits idle while others are overloaded.",
    concepts: [
      {
        id: "load-balancing",
        title: "Load balancing",
        lecture: "L4",
        body: [
          "The run is only as fast as the busiest worker. Balancing spreads work so every worker finishes at about the same time. TaskGrid measures this with the imbalance ratio.",
        ],
        formula: ["imbalance = max(busy time) ÷ mean(busy time)   (1.00 = perfect)"],
        where: { label: "Run detail: worker timeline", href: "/runs" },
        modules: ["engine/policies.py", "engine/metrics.py"],
        owner: "Afham, Wasay",
      },
      {
        id: "policies",
        title: "Scheduling policies",
        lecture: "L14",
        body: [
          "Round robin hands jobs out in turn and ignores load and speed. Least loaded keeps jobs in a global queue and hands them out on demand: each worker holds at most two (one running, one ready), and the next job goes to the worker with the fewest outstanding, so fast workers come back for work more often. Work stealing places jobs round robin, then lets idle workers take work from busy ones.",
          "A policy is one small class with pick(job, workers), so adding a policy means adding one class.",
        ],
        where: { label: "Experiments: policy comparison", href: "/experiments" },
        modules: ["engine/policies.py", "engine/scheduler.py"],
        owner: "Afham",
      },
      {
        id: "work-stealing",
        title: "Work stealing",
        lecture: "L4, L14",
        body: [
          "When a worker reports idle, the scheduler finds the worker with the most queued jobs (at least two) and asks it to give up half of them from the tail of its queue. Stolen jobs are shown in blue.",
        ],
        formula: ["n = ceil(victim queued ÷ 2)"],
        where: { label: "Live: steals counter and blue tiles", href: "/" },
        modules: ["engine/policies.py"],
        owner: "Afham",
      },
    ],
  },
  {
    id: "fault-tolerance",
    title: "Fault tolerance",
    intro: "Workers can crash or freeze. The scheduler notices, cleans up and finishes every job anyway.",
    concepts: [
      {
        id: "heartbeats",
        title: "Heartbeats",
        lecture: "L2",
        body: [
          "Every worker sends a heartbeat every 250 ms from its own thread. Silence is the only signal the scheduler needs: a crashed process and a frozen one look the same from outside.",
        ],
        where: { label: "Live: heartbeat age on each card", href: "/" },
        modules: ["engine/fault.py"],
        owner: "Daniyal",
      },
      {
        id: "failure-detection",
        title: "Failure detection",
        lecture: "L2",
        body: [
          "After two missed heartbeats a worker becomes suspect (orange). If silence lasts past the timeout it is declared dead (red). A suspect worker that speaks again recovers.",
        ],
        formula: ["suspect after 2 × heartbeat_ms,  dead after timeout_ms ≥ max(4 × heartbeat_ms, 500)"],
        where: { label: "Live: worker states", href: "/" },
        modules: ["engine/fault.py"],
        owner: "Daniyal",
      },
      {
        id: "fencing",
        title: "Fencing",
        lecture: "L2",
        body: [
          "Before its jobs are reassigned, a dead worker's process is terminated. A frozen worker must never wake up and finish jobs that someone else is already running.",
        ],
        where: { label: "Live: Freeze a worker", href: "/" },
        modules: ["engine/fault.py"],
        owner: "Daniyal",
      },
      {
        id: "requeue",
        title: "Re-queue and recovery",
        lecture: "L2",
        body: [
          "All outstanding jobs of a dead worker (queued and running) go back to the global queue with attempt + 1 and are placed again by the policy. With auto-restart on, a replacement worker joins with the next free id.",
        ],
        where: { label: "Experiments: fault recovery", href: "/experiments" },
        modules: ["engine/fault.py", "engine/scheduler.py"],
        owner: "Daniyal",
      },
      {
        id: "exactly-once",
        title: "Exactly-once results",
        lecture: "L2",
        body: [
          "The scheduler accepts the first result for each job id and ignores later ones (counted as duplicates). At the end of every finished run lost must be zero, and the result checksum equals the serial run's checksum.",
        ],
        formula: ["lost = total − completed = 0"],
        where: { label: "Live: lost jobs counter", href: "/" },
        modules: ["engine/fault.py", "engine/scheduler.py"],
        owner: "Daniyal",
      },
    ],
  },
  {
    id: "scalability",
    title: "Scalability",
    intro: "How the speed changes as workers are added, and why it stops growing.",
    concepts: [
      {
        id: "speedup",
        title: "Speedup and efficiency",
        lecture: "L13",
        body: [
          "Speedup compares the parallel time with one process doing the same jobs without any messaging. Efficiency says how much of each added worker is actually used.",
        ],
        formula: ["S(p) = T_serial ÷ T(p)", "E(p) = S(p) ÷ p"],
        where: { label: "Experiments: scalability", href: "/experiments" },
        modules: ["bench/"],
        owner: "Wasay",
      },
      {
        id: "amdahl",
        title: "Amdahl's law",
        lecture: "L13",
        body: [
          "If a fraction f of the work is serial, no number of workers can beat 1 ÷ f. TaskGrid fits f to the measured speedups and draws the curve next to the measurements.",
        ],
        formula: ["S(p) = 1 ÷ (f + (1 − f) ÷ p)"],
        where: { label: "Experiments: speedup chart", href: "/experiments" },
        modules: ["bench/"],
        owner: "Wasay",
      },
      {
        id: "karp-flatt",
        title: "Karp–Flatt metric",
        lecture: "L13",
        body: [
          "The experimentally determined serial fraction. If it stays flat, the limit is real serial work; if it grows with p, the limit is overhead such as messaging and core contention.",
        ],
        formula: ["e = (1/S − 1/p) ÷ (1 − 1/p)"],
        where: { label: "Experiments: Karp–Flatt table", href: "/experiments" },
        modules: ["bench/"],
        owner: "Wasay",
      },
    ],
  },
  {
    id: "performance",
    title: "Performance analysis",
    intro: "What is measured in every run and what each number means.",
    concepts: [
      {
        id: "metrics",
        title: "Run metrics",
        lecture: "L10",
        body: [
          "Makespan is first submit to last completion. Throughput is completed jobs per second. Latency is completion minus submit, reported as p50, p95 and p99; wait is the part spent in queues. Utilization is busy time over time alive, per worker.",
          "Detection time is fault to declared dead; recovery time is declared dead to the last of its jobs finishing elsewhere.",
        ],
        where: { label: "Run detail: metrics and latency histogram", href: "/runs" },
        modules: ["engine/metrics.py"],
        owner: "Wasay",
      },
    ],
  },
];
