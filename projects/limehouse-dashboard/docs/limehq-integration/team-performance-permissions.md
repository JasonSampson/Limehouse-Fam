# For the LimeHQ session: new Team Performance checkboxes

The dashboard now shows each person only the Team Performance roles they are
given. LimeHQ needs nine new permissions. **Apply this in LimeHQ before the
dashboard change goes live**, or the page will show no roles to anyone.

## What to add
A new LimeHQ migration (next number) that inserts these into
`permission_catalog`:

```sql
INSERT INTO permission_catalog (module, feature, action, permission_key, label, sort_order) VALUES
  ('dashboard','team_performance_all_roles','view','dashboard.team_performance_all_roles.view','Team Performance: see all roles',61),
  ('dashboard','team_performance_override','edit','dashboard.team_performance_override.edit','Team Performance: enter and override numbers',62),
  ('dashboard','team_performance_portfolio_manager','view','dashboard.team_performance_portfolio_manager.view','Team Performance role: Portfolio Manager',63),
  ('dashboard','team_performance_portfolio_assistant','view','dashboard.team_performance_portfolio_assistant.view','Team Performance role: Portfolio Assistant',64),
  ('dashboard','team_performance_bookkeeper','view','dashboard.team_performance_bookkeeper.view','Team Performance role: Bookkeeping Coordinator',65),
  ('dashboard','team_performance_leasing_specialist','view','dashboard.team_performance_leasing_specialist.view','Team Performance role: Leasing Specialist',66),
  ('dashboard','team_performance_marketing_specialist','view','dashboard.team_performance_marketing_specialist.view','Team Performance role: Marketing Specialist',67),
  ('dashboard','team_performance_administrative_assistant','view','dashboard.team_performance_administrative_assistant.view','Team Performance role: Administrative Assistant',68),
  ('dashboard','team_performance_business_development_manager','view','dashboard.team_performance_business_development_manager.view','Team Performance role: Business Development Manager',69);
```

Grant all nine to the **Owner** role template. Grant nothing else by default.

## Then, on the Roles page
- Check **"View Team Performance"** and that person's **one role box** for each
  staff member who should see their own numbers.
- Check **"see all roles"** and, if they may type or change numbers,
  **"enter and override"** only for the people you choose.

People pick up changes the next time they sign in to the dashboard.

## Note
The dashboard's internal names for three roles are still the old ones
(Portfolio Assistant, Leasing Specialist, Administrative Assistant). The keys
above stay the same when the on-screen names change.

From 2027 the `team_performance_portfolio_assistant` key controls the
**Portfolio Coordinator** tab. Only its label in LimeHQ needs to read
"Team Performance role: Portfolio Coordinator".

Likewise, `team_performance_leasing_specialist` controls the **Portfolio
Associate** tab; its label should read "Team Performance role: Portfolio
Associate".

And `team_performance_administrative_assistant` controls the **Portfolio
Support Specialist** tab; its label should read "Team Performance role:
Portfolio Support Specialist".
