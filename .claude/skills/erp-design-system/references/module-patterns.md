# Layout patterns per ERP module

Each module is designed for how it is actually operated. Use the matching pattern; do not force every screen into a dashboard-plus-table layout.

| Module | Primary user and device | Pattern | Key design requirements |
|---|---|---|---|
| Executive Dashboard | Owner or manager, laptop and phone | **KPI board**: KPI row, then 2–4 trend charts, then exception lists | Period and branch filters in the header; every number drills down; mobile shows KPIs first |
| Accounting / General Ledger | Accountant, desktop | **Master–detail ledger**: filters, dense table, detail drawer | Sticky header, running balance, debit and credit columns aligned, keyboard navigation, export |
| Journal entry | Accountant, desktop | **Spreadsheet-like line editor** | Live debit/credit balance bar, Tab between cells, Enter adds a line, Post disabled while unbalanced |
| Financial Statements | Accountant or auditor, desktop and print | **Report viewer**: parameters bar, then a paginated report | `print.css`, comparative columns, negatives in parentheses, PDF and Excel export |
| Accounts Payable / Receivable | AP/AR clerk, desktop | **Worklist plus aging** | Aging buckets as tabs or chips, bulk select, status badges, statement print |
| Inventory | Store keeper, tablet and desktop | **Item list plus stock card** | Barcode scan input focused, unit conversions visible, low-stock badges |
| Purchasing | Buyer, desktop | **Document flow**: PR → PO → GRN → Invoice stepper | Stepper with status, three-way match indicators |
| Sales | Sales staff, desktop and tablet | **Document editor** (quote → order → invoice) | Customer credit status in the header, ZATCA QR on the invoice |
| POS | Cashier, touch tablet | **Full-screen touch grid**: category tabs, item grid, ticket pane | Tap targets ≥ 56px, no hover-only actions, large totals, works offline, high-contrast option |
| Restaurants (orders and tables) | Waiter or captain, tablet and phone | **Floor plan plus ticket** | Table status colours with icons, timers, split and merge bills |
| Kitchens (KDS) | Chef, wall-mounted screen | **Ticket wall**: columns by status | Readable at 2 m (≥ 24px items), timers turn amber then red, bump with one tap, dark theme by default |
| Human Resources | HR officer, desktop | **Directory plus profile tabs** | Profile tabs (personal, contract, documents, leave), document expiry badges |
| Payroll | Payroll officer, desktop | **Run wizard**: period → review grid → approve → WPS file | Variance against last month highlighted, locked after approval |
| CRM | Sales and marketing, desktop and phone | **Pipeline board plus contact timeline** | Drag between stages with a keyboard alternative |
| Projects | Project manager, desktop | **List, board and timeline toggle** | Budget against actual bar, milestones |
| Fixed Assets | Accountant, desktop | **Register plus asset card** | Depreciation schedule table, disposal flow with confirmation |
| Reports | All roles | **Report catalogue** (searchable cards), then the report viewer | Favourites, recent, parameter memory |
| Administration / Settings | Admin, desktop | **Settings sections**: side nav plus form panels | Grouped settings, explicit Save per section, audit trail visible |
| Single-task utilities (for example the archive helper) | Any role, phone first | **Stepped form**: numbered cards, then a sticky action bar | One column at ≤ 680px, one primary action |
