-- Run separately using the future application's DATABASE_URL runtime role.
BEGIN TRANSACTION READ ONLY;
SELECT r.rolname AS name, r.rolsuper AS superuser, r.rolbypassrls AS bypass_rls,
       r.rolcreatedb AS create_db, r.rolcreaterole AS create_role,
       has_schema_privilege(current_user,'public','CREATE') AS can_create_tables,
       EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
               WHERE n.nspname='public' AND c.relowner=r.oid) AS owns_tables,
       EXISTS (SELECT 1 FROM pg_roles p
               WHERE pg_has_role(current_user,p.oid,'MEMBER')
                 AND (p.rolsuper OR p.rolbypassrls OR p.rolcreatedb OR p.rolcreaterole
                      OR EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
                                 WHERE n.nspname='public' AND c.relowner=p.oid))) AS privileged_memberships
FROM pg_roles r WHERE r.rolname=current_user;
COMMIT;
