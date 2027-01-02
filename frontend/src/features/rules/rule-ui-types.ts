export interface TrailingColumn {
  id: string;
  label: string;
  width?: string;
  align?: 'left' | 'right' | 'center';
}

export interface RepeaterItem {
  id: string;
  enabled: boolean;
  value: string;
}

export type RulePillTone = 'neutral' | 'primary' | 'success' | 'warning' | 'error' | 'tertiary';

export interface SegmentedOption<T extends string = string> {
  value: T;
  label: string;
  disabled?: boolean;
  tip?: string;
  testId?: string;
}
