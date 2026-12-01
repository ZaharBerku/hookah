-- Run on the Strapi 4 database right before the first Strapi 5 boot: removes draft product localizations whose
-- localization link is one-way, which Strapi 5 would otherwise serve as the document's draft.
-- Usage: psql -v expected=<orphan rows> -v ON_ERROR_STOP=1 -d <db> -f pre-migration-cleanup.sql
begin;
create temp table orphan_products on commit drop as
select distinct p.id from products p
join products_localizations_links l on l.product_id = p.id
where p.published_at is null
  and not exists (select 1 from products_localizations_links b where b.product_id = l.inv_product_id and b.inv_product_id = p.id);

select count(*) as orphan_rows, string_agg(id::text, ',' order by id) as ids from orphan_products;
select (select count(*) from orphan_products) = :expected as count_matches_expected \gset
\if :count_matches_expected
\else
  \echo 'orphan row count differs from -v expected; rolling back'
  rollback;
  \quit
\endif

select 'before' as at, (select count(*) from products) products, (select count(*) from products where published_at is null) drafts,
  (select count(*) from products_components) product_components, (select count(*) from files_related_morphs where related_type = 'api::product.product') product_media;

create temp table orphan_cmps on commit drop as
select component_type, component_id from products_components where entity_id in (select id from orphan_products);
delete from components_products_hookahs where id in (select component_id from orphan_cmps where component_type = 'products.hookah');
delete from components_products_tobaccos where id in (select component_id from orphan_cmps where component_type = 'products.tobacco');
delete from components_products_coals where id in (select component_id from orphan_cmps where component_type = 'products.coal');
delete from components_products_accessories where id in (select component_id from orphan_cmps where component_type = 'products.accessory');
delete from components_additional_colors where id in (select component_id from orphan_cmps where component_type = 'additional.color');
delete from files_related_morphs where related_type = 'api::product.product' and related_id in (select id from orphan_products);
delete from products where id in (select id from orphan_products);

select 'after' as at, (select count(*) from products) products, (select count(*) from products where published_at is null) drafts,
  (select count(*) from products_components) product_components, (select count(*) from files_related_morphs where related_type = 'api::product.product') product_media;
commit;
