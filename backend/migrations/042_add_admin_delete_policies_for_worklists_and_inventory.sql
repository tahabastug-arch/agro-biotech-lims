-- ============================================================================
-- Migration: 042_add_admin_delete_policies_for_worklists_and_inventory.sql
-- Purpose: Grant lab_admin-scoped DELETE RLS policies and least-privilege
--          DELETE table permissions on public.worklists and
--          public.inventory_items while preserving FORCE RLS and lab isolation.
-- ============================================================================

-- 1. public.worklists: allow lab_admin to delete worklists in their active lab
DROP POLICY IF EXISTS worklists_delete_policy ON public.worklists;
CREATE POLICY worklists_delete_policy ON public.worklists
  FOR DELETE TO lims_app
  USING (
    lab_id = (SELECT public.current_authenticated_lab_id())
    AND (SELECT public.app_is_active_member_of_current_lab())
    AND (SELECT public.app_current_user_lab_role()) = 'lab_admin'
  );

GRANT DELETE ON TABLE public.worklists TO lims_app;

-- 2. public.inventory_items: allow lab_admin to delete unreferenced items in their active lab
DROP POLICY IF EXISTS inventory_items_delete_policy ON public.inventory_items;
CREATE POLICY inventory_items_delete_policy ON public.inventory_items
  FOR DELETE TO lims_app
  USING (
    lab_id = (SELECT public.current_authenticated_lab_id())
    AND (SELECT public.app_is_active_member_of_current_lab())
    AND (SELECT public.app_current_user_lab_role()) = 'lab_admin'
  );

GRANT DELETE ON TABLE public.inventory_items TO lims_app;
