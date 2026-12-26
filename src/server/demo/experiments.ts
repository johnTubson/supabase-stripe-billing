export const LAB_EXPERIMENTS = [
  'drop_and_cancel',
  'send_three',
  'stall_worker',
  'reconcile',
] as const;
export type LabExperiment = (typeof LAB_EXPERIMENTS)[number];
