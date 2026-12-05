export function portAvailable(port: number): Promise<boolean>;
export function groupFindings(findings?: Record<string, any>[]): Record<string, any>[];
export function observationList(state: Record<string, any>): Record<string, any>[];
export function reviewObservation(state: Record<string, any>, review: Record<string, any>): Record<string, any>;
export function dashboardData(root: string): Record<string, any>;
export interface DashboardPhase {
  id: string;
  slug: string;
  title: string;
  status: "todo" | "in-progress" | "done" | "blocked" | "skipped";
  priority: "P0" | "P1" | "P2" | "P3" | null;
  description: string;
  depends_on: string[];
}
export interface DashboardRoadmap { name: string; description: string; phases: DashboardPhase[] }
export function dashboardRoadmap(root: string): DashboardRoadmap | null;
export function dashboardPhaseDir(root: string, phase: Pick<DashboardPhase, "id" | "slug">): string;
