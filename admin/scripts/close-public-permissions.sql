-- Run on the Strapi 5 database after its first boot and before traffic is switched,
-- then confirm with: node scripts/check-public-permissions.js
begin;
delete from up_permissions p
 using up_permissions_role_lnk l, up_roles r
 where l.permission_id = p.id
   and l.role_id = r.id
   and (r.type = 'authenticated' or (r.type = 'public' and p.action <> 'plugin::i18n.locales.listLocales'));
update strapi_core_store_settings
   set value = jsonb_set(value::jsonb, '{allow_register}', 'false')::text
 where key = 'plugin_users-permissions_advanced';
commit;
