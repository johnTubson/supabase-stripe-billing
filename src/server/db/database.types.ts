export type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[];

export type Database = {
  public: {
    Tables: {
      billing_customers: {
        Row: {
          last_synced_at: string | null;
          org_id: string;
          stripe_customer_id: string;
        };
        ComputedFields: never;
        Insert: {
          last_synced_at?: string | null;
          org_id: string;
          stripe_customer_id: string;
        };
        Update: {
          last_synced_at?: string | null;
          org_id?: string;
          stripe_customer_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'billing_customers_org_id_fkey';
            columns: ['org_id'];
            isOneToOne: true;
            referencedRelation: 'organizations';
            referencedColumns: ['id'];
          },
        ];
      };
      memberships: {
        Row: {
          org_id: string;
          role: Database['public']['Enums']['org_role'];
          user_id: string;
        };
        ComputedFields: never;
        Insert: {
          org_id: string;
          role: Database['public']['Enums']['org_role'];
          user_id: string;
        };
        Update: {
          org_id?: string;
          role?: Database['public']['Enums']['org_role'];
          user_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'memberships_org_id_fkey';
            columns: ['org_id'];
            isOneToOne: false;
            referencedRelation: 'organizations';
            referencedColumns: ['id'];
          },
        ];
      };
      organizations: {
        Row: {
          created_at: string;
          id: string;
          is_demo: boolean;
          name: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          id?: string;
          is_demo?: boolean;
          name: string;
        };
        Update: {
          created_at?: string;
          id?: string;
          is_demo?: boolean;
          name?: string;
        };
        Relationships: [];
      };
      plan_features: {
        Row: {
          max_projects: number;
          plan: string;
          rank: number;
        };
        ComputedFields: never;
        Insert: {
          max_projects: number;
          plan: string;
          rank: number;
        };
        Update: {
          max_projects?: number;
          plan?: string;
          rank?: number;
        };
        Relationships: [];
      };
      plans: {
        Row: {
          plan: string;
          stripe_price_id: string;
        };
        ComputedFields: never;
        Insert: {
          plan: string;
          stripe_price_id: string;
        };
        Update: {
          plan?: string;
          stripe_price_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'plans_plan_fkey';
            columns: ['plan'];
            isOneToOne: false;
            referencedRelation: 'plan_features';
            referencedColumns: ['plan'];
          },
        ];
      };
      projects: {
        Row: {
          created_at: string;
          id: string;
          name: string;
          org_id: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          id?: string;
          name: string;
          org_id: string;
        };
        Update: {
          created_at?: string;
          id?: string;
          name?: string;
          org_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'projects_org_id_fkey';
            columns: ['org_id'];
            isOneToOne: false;
            referencedRelation: 'organizations';
            referencedColumns: ['id'];
          },
        ];
      };
      subscriptions: {
        Row: {
          cancel_at_period_end: boolean;
          current_period_end: string | null;
          id: string;
          org_id: string;
          past_due_since: string | null;
          price_id: string;
          status: Database['public']['Enums']['subscription_status'];
          synced_at: string;
        };
        ComputedFields: never;
        Insert: {
          cancel_at_period_end: boolean;
          current_period_end?: string | null;
          id: string;
          org_id: string;
          past_due_since?: string | null;
          price_id: string;
          status: Database['public']['Enums']['subscription_status'];
          synced_at?: string;
        };
        Update: {
          cancel_at_period_end?: boolean;
          current_period_end?: string | null;
          id?: string;
          org_id?: string;
          past_due_since?: string | null;
          price_id?: string;
          status?: Database['public']['Enums']['subscription_status'];
          synced_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'subscriptions_org_id_fkey';
            columns: ['org_id'];
            isOneToOne: false;
            referencedRelation: 'organizations';
            referencedColumns: ['id'];
          },
        ];
      };
    };
    Views: {
      [_ in never]: never;
    };
    Functions: {
      add_member: {
        Args: { p_org: string; p_role: Database['public']['Enums']['org_role']; p_user: string };
        Returns: undefined;
      };
      apply_customer_snapshot: {
        Args: { p_customer: string; p_lease_token: string; p_subscriptions: Json };
        Returns: string;
      };
      change_role: {
        Args: { p_org: string; p_role: Database['public']['Enums']['org_role']; p_user: string };
        Returns: undefined;
      };
      claim_sync_jobs: {
        Args: { p_customer?: string; p_lease_seconds?: number; p_limit: number };
        Returns: {
          lease_token: string;
          stripe_customer_id: string;
        }[];
      };
      create_organization: { Args: { p_name: string }; Returns: string };
      create_project: { Args: { p_name: string; p_org: string }; Returns: string };
      delete_expired_demo_teams: { Args: { p_orgs: string[] }; Returns: undefined };
      fail_sync_job: {
        Args: { p_customer: string; p_error_code: string; p_lease_token: string };
        Returns: string;
      };
      finish_demo_cleanup: { Args: Record<PropertyKey, never>; Returns: number };
      get_billing_account: {
        Args: { p_org: string; p_user: string };
        Returns: {
          pro_price_id: string;
          stripe_customer_id: string;
        }[];
      };
      get_health: {
        Args: Record<PropertyKey, never>;
        Returns: {
          last_cleanup_at: string;
          last_reconcile_at: string;
          oldest_due_seconds: number;
          stopped_jobs: number;
        }[];
      };
      get_lab: { Args: { p_org: string; p_user: string }; Returns: Json };
      get_org_access: {
        Args: { p_org: string };
        Returns: {
          grace_ends_at: string;
          max_projects: number;
          plan: string;
        }[];
      };
      get_workspace: {
        Args: { p_org: string };
        Returns: {
          cancel_at_period_end: boolean;
          current_period_end: string;
          grace_ends_at: string;
          max_projects: number;
          name: string;
          plan: string;
          project_count: number;
          role: Database['public']['Enums']['org_role'];
          subscription_status: Database['public']['Enums']['subscription_status'];
          teams: Json;
        }[];
      };
      ingest_stripe_event: {
        Args: { p_customer?: string; p_id: string; p_type: string };
        Returns: string;
      };
      is_webhook_dropped: { Args: { p_customer: string }; Returns: boolean };
      list_expired_demo_teams: {
        Args: { p_limit: number };
        Returns: {
          org_id: string;
          stripe_customer_id: string;
        }[];
      };
      queue_differences: {
        Args: { p_delay_seconds: number; p_subscriptions: Json };
        Returns: number;
      };
      record_lab_events: { Args: { p_events: Json }; Returns: undefined };
      remove_member: { Args: { p_org: string; p_user: string }; Returns: undefined };
      request_sync: {
        Args: { p_customer: string; p_delay_seconds?: number; p_reason: string };
        Returns: undefined;
      };
      save_billing_customer: { Args: { p_customer: string; p_org: string }; Returns: string };
      set_webhook_drop: { Args: { p_dropping: boolean; p_org: string }; Returns: undefined };
      start_demo: { Args: { p_user: string }; Returns: string };
      use_rate_limit: {
        Args: { p_action: string; p_limit: number; p_org: string; p_window_seconds: number };
        Returns: boolean;
      };
    };
    Enums: {
      org_role: 'owner' | 'admin' | 'member';
      subscription_status:
        | 'incomplete'
        | 'incomplete_expired'
        | 'trialing'
        | 'active'
        | 'past_due'
        | 'canceled'
        | 'unpaid'
        | 'paused';
    };
    CompositeTypes: {
      [_ in never]: never;
    };
  };
};

type DatabaseWithoutInternals = Omit<Database, '__InternalSupabase'>;

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, 'public'>];

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema['Tables'] & DefaultSchema['Views'])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals;
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions['schema']]['Tables'] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions['schema']]['Views'])
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions['schema']]['Tables'] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions['schema']]['Views'])[TableName] extends {
      Row: infer R;
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema['Tables'] & DefaultSchema['Views'])
    ? (DefaultSchema['Tables'] & DefaultSchema['Views'])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R;
      }
      ? R
      : never
    : never;

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    keyof DefaultSchema['Tables'] | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals;
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions['schema']]['Tables']
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions['schema']]['Tables'][TableName] extends {
      Insert: infer I;
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema['Tables']
    ? DefaultSchema['Tables'][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I;
      }
      ? I
      : never
    : never;

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    keyof DefaultSchema['Tables'] | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals;
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions['schema']]['Tables']
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions['schema']]['Tables'][TableName] extends {
      Update: infer U;
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema['Tables']
    ? DefaultSchema['Tables'][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U;
      }
      ? U
      : never
    : never;

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    keyof DefaultSchema['Enums'] | { schema: keyof DatabaseWithoutInternals },
  EnumName extends (DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals;
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions['schema']]['Enums']
    : never) = never,
> = DefaultSchemaEnumNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions['schema']]['Enums'][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema['Enums']
    ? DefaultSchema['Enums'][DefaultSchemaEnumNameOrOptions]
    : never;

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    keyof DefaultSchema['CompositeTypes'] | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends (PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals;
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions['schema']]['CompositeTypes']
    : never) = never,
> = PublicCompositeTypeNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions['schema']]['CompositeTypes'][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema['CompositeTypes']
    ? DefaultSchema['CompositeTypes'][PublicCompositeTypeNameOrOptions]
    : never;

export const Constants = {
  public: {
    Enums: {
      org_role: ['owner', 'admin', 'member'],
      subscription_status: [
        'incomplete',
        'incomplete_expired',
        'trialing',
        'active',
        'past_due',
        'canceled',
        'unpaid',
        'paused',
      ],
    },
  },
} as const;
