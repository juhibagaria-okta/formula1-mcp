// All data in this file is fictional. Names, numbers and results are invented for the demo.

export type TeamId = "ferrari" | "mclaren";
export type Tire = "soft" | "medium" | "hard";

export interface Team {
  id: TeamId;
  name: string;
  base: string;
  principal: string;
}

export interface Driver {
  id: string;
  teamId: TeamId;
  name: string;
  number: number;
}

export interface Race {
  id: string;
  name: string;
  date: string;
  laps: number;
  /** Driver ids in finishing order. */
  finishOrder: string[];
}

export interface Part {
  id: string;
  teamId: TeamId;
  name: string;
  category: "power-unit" | "aero" | "tires" | "chassis" | "electronics";
  stock: number;
  unitCostUsd: number;
}

export interface Strategy {
  teamId: TeamId;
  raceId: string;
  plannedStops: number;
  tires: Tire[];
}

export interface Order {
  orderId: string;
  teamId: TeamId;
  partId: string;
  quantity: number;
  totalCostUsd: number;
}

export const teams: Team[] = [
  { id: "ferrari", name: "Scuderia Ferrari (fictional)", base: "Maranello, Italy", principal: "Elena Rossi" },
  { id: "mclaren", name: "McLaren Racing (fictional)", base: "Woking, England", principal: "Graham Whitfield" },
];

export const drivers: Driver[] = [
  { id: "fer-1", teamId: "ferrari", name: "Luca Ferrante", number: 16 },
  { id: "fer-2", teamId: "ferrari", name: "Marco Valli", number: 55 },
  { id: "mcl-1", teamId: "mclaren", name: "Oliver Hartley", number: 4 },
  { id: "mcl-2", teamId: "mclaren", name: "Jonas Reiter", number: 81 },
];

export const races: Race[] = [
  { id: "r1", name: "Desert Grand Prix", date: "2026-03-08", laps: 20, finishOrder: ["fer-1", "mcl-1", "mcl-2", "fer-2"] },
  { id: "r2", name: "Harbor Grand Prix", date: "2026-03-22", laps: 20, finishOrder: ["mcl-1", "fer-1", "fer-2", "mcl-2"] },
  { id: "r3", name: "Alpine Grand Prix", date: "2026-04-12", laps: 20, finishOrder: ["mcl-2", "mcl-1", "fer-1", "fer-2"] },
  { id: "r4", name: "Coastal Grand Prix", date: "2026-05-03", laps: 20, finishOrder: ["fer-2", "fer-1", "mcl-1", "mcl-2"] },
  { id: "r5", name: "Old Town Grand Prix", date: "2026-05-24", laps: 20, finishOrder: ["fer-1", "fer-2", "mcl-2", "mcl-1"] },
  { id: "r6", name: "Night Circuit Grand Prix", date: "2026-06-14", laps: 20, finishOrder: ["mcl-1", "mcl-2", "fer-1", "fer-2"] },
];

export const POINTS = [25, 18, 15, 12];

const partSeed: Array<[string, Part["category"], number, number]> = [
  ["Power unit", "power-unit", 3, 2_500_000],
  ["Front wing", "aero", 6, 180_000],
  ["Rear wing", "aero", 5, 160_000],
  ["Floor assembly", "aero", 4, 220_000],
  ["Gearbox", "chassis", 3, 400_000],
  ["Tire set (soft)", "tires", 24, 2_800],
  ["Tire set (hard)", "tires", 24, 2_600],
  ["ECU", "electronics", 4, 90_000],
];

export const parts: Part[] = teams.flatMap((t) =>
  partSeed.map(([name, category, stock, unitCostUsd], i) => ({
    id: `${t.id}-p${i + 1}`,
    teamId: t.id,
    name,
    category,
    stock,
    unitCostUsd,
  })),
);

export const strategies = new Map<string, Strategy>();
export const orders: Order[] = [];

export function findDriver(id: string): Driver | undefined {
  return drivers.find((d) => d.id === id);
}

export function findRace(id: string): Race | undefined {
  return races.find((r) => r.id === id);
}

export function driverStats(driverId: string) {
  let points = 0;
  let wins = 0;
  let podiums = 0;
  for (const race of races) {
    const pos = race.finishOrder.indexOf(driverId);
    if (pos < 0) continue;
    points += POINTS[pos] ?? 0;
    if (pos === 0) wins++;
    if (pos < 3) podiums++;
  }
  return { points, wins, podiums };
}

export function raceResults(race: Race) {
  return race.finishOrder.map((driverId, i) => ({
    position: i + 1,
    driverId,
    driver: findDriver(driverId)?.name,
    teamId: findDriver(driverId)?.teamId,
    points: POINTS[i] ?? 0,
  }));
}

/** Deterministic fake lap times so results are stable across calls. */
export function lapTimes(race: Race, driverId: string) {
  const driver = findDriver(driverId);
  if (!driver) return [];
  const seed = [...`${race.id}${driverId}`].reduce((a, c) => a + c.charCodeAt(0), 0);
  const strategyKey = `${driver.teamId}:${race.id}`;
  const strategy = strategies.get(strategyKey);
  const stint = strategy ? Math.max(1, Math.floor(race.laps / (strategy.plannedStops + 1))) : 10;
  const tires: Tire[] = strategy?.tires?.length ? strategy.tires : ["medium", "hard"];
  return Array.from({ length: race.laps }, (_, i) => {
    const wobble = ((seed * (i + 7)) % 900) / 1000; // 0.0 - 0.9 s
    return {
      lap: i + 1,
      seconds: Number((88 + wobble + (i % stint) * 0.05).toFixed(3)),
      tire: tires[Math.min(Math.floor(i / stint), tires.length - 1)],
    };
  });
}
