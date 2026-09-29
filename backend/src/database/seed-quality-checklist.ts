/**
 * seed-quality-checklist.ts
 * Loads the ISO 9001:2015 QMS audit checklist as categories → sections → items,
 * tagged `type='ISO9001'`, alongside the existing EHS checklist. NON-DESTRUCTIVE:
 * only touches ISO9001 rows (never the EHS 28). Idempotent — it clears and re-inserts
 * the ISO9001 checklist each run, but REFUSES if any audit responses already exist
 * for ISO9001 items (i.e. real Quality audits have started) unless FORCE=1.
 *
 * Pure DML (DELETE/INSERT) — runs as the app role from the normal .env. Run:
 *   # staging:
 *   DB_NAME=mahsr_safety_staging npx ts-node src/database/seed-quality-checklist.ts
 *   # prod:
 *   npx ts-node src/database/seed-quality-checklist.ts
 * Requires migration 015 applied first (checklist_types + audit_categories.type).
 *
 * Source: `ISO9001 checklist.pdf`. Structure: 7 ISO clauses (4–10) as categories +
 * a "Construction Project QMS Site Audit" add-on; sub-clauses as sections; each
 * audit question an item (standard_reference = sub-clause, evidence_required =
 * the checklist's "Objective Evidence" column where given).
 */
import { db } from './connection';
import { logger } from '../utils/logger';

const CHECKLIST_TYPE = 'ISO9001';
// Baseline so every ISO 9001 audit (all created after this) includes these items.
const EFFECTIVE_FROM = '2000-01-01';

interface Item { q: string; ev?: string }
interface Section { code: string; name: string; items: Item[] }
interface Category { code: string; name: string; sections: Section[] }

const CATEGORIES: Category[] = [
  {
    code: '4', name: 'Context of the Organization', sections: [
      { code: '4.1', name: 'Understanding the Organization & its Context', items: [
        { q: 'Have internal and external issues relevant to the QMS been determined?', ev: 'Context analysis' },
        { q: 'Are technological, economic, regulatory and organizational issues considered?', ev: 'Context review' },
      ]},
      { code: '4.2', name: 'Needs & Expectations of Interested Parties', items: [
        { q: 'Have relevant interested parties been identified?', ev: 'Interested-party register' },
        { q: 'Have relevant needs and expectations been determined?', ev: 'Stakeholder matrix' },
      ]},
      { code: '4.3', name: 'Scope of the QMS', items: [
        { q: 'Is the QMS scope defined and documented?', ev: 'Scope statement' },
        { q: 'Does the scope consider products, services and organizational boundaries?', ev: 'QMS scope' },
      ]},
      { code: '4.4', name: 'QMS & its Processes', items: [
        { q: 'Have QMS processes been identified and established?', ev: 'Process map' },
        { q: 'Are process inputs, outputs, responsibilities and criteria defined?', ev: 'Process documentation' },
        { q: 'Are process risks and opportunities addressed?', ev: 'Risk register' },
        { q: 'Are processes monitored and improved?', ev: 'KPI / improvement records' },
      ]},
    ],
  },
  {
    code: '5', name: 'Leadership', sections: [
      { code: '5.1', name: 'Leadership & Commitment', items: [
        { q: 'Does top management demonstrate leadership and commitment to the QMS?', ev: 'Management interview' },
        { q: 'Is the QMS integrated into business processes?', ev: 'Process records' },
        { q: 'Are adequate resources provided?', ev: 'Resource plans' },
        { q: 'Is customer focus demonstrated?', ev: 'Customer feedback / objectives' },
      ]},
      { code: '5.2', name: 'Quality Policy', items: [
        { q: 'Is a Quality Policy established?', ev: 'Approved policy' },
        { q: "Is the policy appropriate to the organization's purpose and context?", ev: 'Policy' },
        { q: 'Does the policy provide a framework for quality objectives?', ev: 'Policy / objectives' },
        { q: 'Is the policy communicated and understood?', ev: 'Interviews / training' },
      ]},
      { code: '5.3', name: 'Roles, Responsibilities & Authorities', items: [
        { q: 'Are responsibilities and authorities defined?', ev: 'Organization chart / JDs' },
        { q: 'Are QMS responsibilities communicated?', ev: 'Interviews' },
        { q: 'Is accountability for QMS performance assigned?', ev: 'Responsibility matrix' },
      ]},
    ],
  },
  {
    code: '6', name: 'Planning', sections: [
      { code: '6.1', name: 'Actions to Address Risks & Opportunities', items: [
        { q: 'Have QMS risks and opportunities been identified?', ev: 'Risk register' },
        { q: 'Are actions planned to address them?', ev: 'Action plan' },
        { q: 'Is the effectiveness of actions evaluated?', ev: 'Review records' },
      ]},
      { code: '6.2', name: 'Quality Objectives', items: [
        { q: 'Are quality objectives established?', ev: 'Quality objectives' },
        { q: 'Are objectives measurable and monitored?', ev: 'KPI dashboard' },
        { q: 'Are objectives consistent with the Quality Policy?', ev: 'Policy / objectives' },
        { q: 'Are responsibilities and resources assigned?', ev: 'Action plan' },
        { q: 'Are objectives communicated and updated?', ev: 'Meeting records' },
      ]},
      { code: '6.3', name: 'Planning of Changes', items: [
        { q: 'Are QMS changes planned systematically?', ev: 'Change records' },
        { q: 'Are consequences of changes evaluated?', ev: 'Change assessment' },
        { q: 'Are resources and responsibilities defined?', ev: 'Change plan' },
        { q: 'Is QMS integrity maintained during changes?', ev: 'Implementation records' },
      ]},
    ],
  },
  {
    code: '7', name: 'Support', sections: [
      { code: '7.1', name: 'Resources', items: [
        { q: 'Are adequate resources available?', ev: 'Resource plan' },
        { q: 'Are competent people provided?', ev: 'Manpower records' },
        { q: 'Is infrastructure adequate?', ev: 'Maintenance records' },
        { q: 'Is the work environment suitable?', ev: 'Inspection records' },
        { q: 'Are monitoring and measuring resources controlled?', ev: 'Calibration records' },
        { q: 'Is organizational knowledge maintained and available?', ev: 'Knowledge records' },
      ]},
      { code: '7.2', name: 'Competence', items: [
        { q: 'Are competency requirements defined?' },
        { q: 'Are personnel competent based on education, training or experience?' },
        { q: 'Are training needs identified?' },
        { q: 'Is training effectiveness evaluated?' },
        { q: 'Are competency records maintained?' },
      ]},
      { code: '7.3', name: 'Awareness', items: [
        { q: 'Are staff aware of the Quality Policy?' },
        { q: 'Are staff aware of the quality objectives?' },
        { q: 'Are staff aware of their contribution to QMS effectiveness?' },
        { q: 'Are staff aware of the consequences of nonconformity?' },
        { q: 'Are staff aware of customer requirements?' },
      ]},
      { code: '7.4', name: 'Communication', items: [
        { q: 'Is internal communication defined and effective?' },
        { q: 'Is external communication defined and effective?' },
        { q: 'Is it clear what to communicate?' },
        { q: 'Is it clear when to communicate?' },
        { q: 'Is it clear with whom to communicate?' },
        { q: 'Is communication controlled?' },
      ]},
      { code: '7.5', name: 'Documented Information', items: [
        { q: 'Is document approval controlled?' },
        { q: 'Is document revision control in place?' },
        { q: 'Is documented information available at point of use?' },
        { q: 'Is documented information protected from loss/damage?' },
        { q: 'Are obsolete documents controlled?' },
        { q: 'Is record retention defined and applied?' },
        { q: 'Is documented information from external sources controlled?' },
      ]},
    ],
  },
  {
    code: '8', name: 'Operation', sections: [
      { code: '8.1', name: 'Operational Planning & Control', items: [
        { q: 'Are operational processes planned and controlled?', ev: 'Procedures / plans' },
        { q: 'Are acceptance criteria defined?', ev: 'Specifications / ITP' },
        { q: 'Are required resources available?', ev: 'Resource records' },
        { q: 'Are process controls implemented?', ev: 'Site / production records' },
        { q: 'Are documented procedures maintained where required?', ev: 'SOP / WI' },
      ]},
      { code: '8.2', name: 'Requirements for Products & Services', items: [
        { q: 'Is customer communication managed?' },
        { q: 'Are product/service requirements determined?' },
        { q: 'Are requirements reviewed before commitment?' },
        { q: 'Are changes to requirements controlled?' },
        { q: 'Is customer feedback captured?' },
        { q: 'Is complaints handling in place?' },
      ]},
      { code: '8.3', name: 'Design & Development (where applicable)', items: [
        { q: 'Are design inputs defined?' },
        { q: 'Are design outputs defined?' },
        { q: 'Are design reviews conducted?' },
        { q: 'Is design verification performed?' },
        { q: 'Is design validation performed?' },
        { q: 'Are design changes controlled?' },
        { q: 'Are design records maintained?' },
      ]},
      { code: '8.4', name: 'Control of Externally Provided Processes, Products & Services', items: [
        { q: 'Are suppliers evaluated?' },
        { q: 'Is supplier selection controlled?' },
        { q: 'Are purchase specifications defined?' },
        { q: 'Is supplier performance monitored?' },
        { q: 'Is incoming inspection performed?' },
        { q: 'Are outsourced process controls defined?' },
      ]},
      { code: '8.5', name: 'Production & Service Provision', items: [
        { q: 'Are controlled work instructions available?' },
        { q: 'Is personnel competent for the work?' },
        { q: 'Is suitable equipment provided?' },
        { q: 'Are monitoring activities performed?' },
        { q: 'Are identification and traceability maintained?' },
        { q: 'Is customer property controlled?' },
        { q: 'Is preservation of outputs ensured?' },
        { q: 'Are post-delivery activities managed?' },
        { q: 'Is change control applied?' },
      ]},
      { code: '8.6', name: 'Release of Products & Services', items: [
        { q: 'Are required inspections completed before release?' },
        { q: 'Are acceptance criteria met before release?' },
        { q: 'Are required approvals obtained before release?' },
        { q: 'Are release records maintained?' },
      ]},
      { code: '8.7', name: 'Control of Nonconforming Outputs', items: [
        { q: 'Is nonconforming output identified?' },
        { q: 'Is nonconforming output segregated/controlled?' },
        { q: 'Are NCRs issued?' },
        { q: 'Is disposition decided and recorded?' },
        { q: 'Is rework/reinspection controlled?' },
        { q: 'Are customer concessions handled where applicable?' },
        { q: 'Are records of nonconformity maintained?' },
      ]},
    ],
  },
  {
    code: '9', name: 'Performance Evaluation', sections: [
      { code: '9.1', name: 'Monitoring, Measurement, Analysis & Evaluation', items: [
        { q: 'Are QMS KPIs established?', ev: 'KPI dashboard' },
        { q: 'Is customer satisfaction monitored?', ev: 'Survey / feedback' },
        { q: 'Are process performance indicators monitored?', ev: 'KPI records' },
        { q: 'Is product/service conformity evaluated?', ev: 'Inspection records' },
        { q: 'Are trends analysed?', ev: 'Analysis reports' },
        { q: 'Are results used for improvement?', ev: 'Improvement actions' },
      ]},
      { code: '9.1.2', name: 'Customer Satisfaction', items: [
        { q: 'Is customer feedback collected?' },
        { q: 'Are complaints tracked?' },
        { q: 'Are customer surveys conducted?' },
        { q: 'Is repeat business monitored?' },
        { q: 'Are warranty/claims data reviewed?' },
        { q: 'Are customer performance ratings reviewed?' },
      ]},
      { code: '9.2', name: 'Internal Audit', items: [
        { q: 'Is an audit programme established?' },
        { q: 'Are audit criteria defined?' },
        { q: 'Is auditor competence ensured?' },
        { q: 'Is auditor impartiality ensured?' },
        { q: 'Is audit scope defined?' },
        { q: 'Are audit findings documented?' },
        { q: 'Are corrective actions tracked?' },
        { q: 'Is follow-up verification performed?' },
        { q: 'Are audit records maintained?' },
      ]},
      { code: '9.3', name: 'Management Review', items: [
        { q: 'Do management review inputs cover audit results, customer satisfaction, process performance, conformity, nonconformities, corrective actions, monitoring, supplier performance, risks & opportunities, resources and improvement opportunities?', ev: 'Management review minutes' },
        { q: 'Do management review outputs cover improvement decisions, QMS changes, resource requirements and action plans?', ev: 'Review minutes / actions' },
      ]},
    ],
  },
  {
    code: '10', name: 'Improvement', sections: [
      { code: '10.1', name: 'General', items: [
        { q: 'Are improvement opportunities identified and implemented?', ev: 'Improvement records' },
      ]},
      { code: '10.2', name: 'Nonconformity & Corrective Action', items: [
        { q: 'Is nonconformity (NCR) identification in place?' },
        { q: 'Is immediate correction taken?' },
        { q: 'Is root-cause analysis performed?' },
        { q: 'Is corrective action defined?' },
        { q: 'Is responsibility assigned?' },
        { q: 'Is a target date set?' },
        { q: 'Is effectiveness verification performed?' },
        { q: 'Are QMS updates made where required?' },
      ]},
      { code: '10.3', name: 'Continual Improvement', items: [
        { q: 'Is there evidence of process improvement?' },
        { q: 'Is there evidence of reduced defects?' },
        { q: 'Is there evidence of reduced rework?' },
        { q: 'Is there evidence of improved customer satisfaction?' },
        { q: 'Is there evidence of improved process performance?' },
        { q: 'Is there evidence of technology improvement?' },
        { q: 'Are lessons learned captured?' },
        { q: 'Is there evidence of cost/quality improvement?' },
      ]},
    ],
  },
  {
    code: 'CON', name: 'Construction Project QMS Site Audit', sections: [
      { code: 'CON', name: 'Site Audit Additional Checks', items: [
        { q: 'Are approved drawings available and current?' },
        { q: 'Are method statements in place?' },
        { q: 'Are Inspection and Test Plans (ITP) in place?' },
        { q: 'Are material approvals obtained?' },
        { q: 'Is material inspection performed?' },
        { q: 'Is incoming material inspection performed?' },
        { q: 'Are test reports available?' },
        { q: 'Are calibration certificates available?' },
        { q: 'Are survey records maintained?' },
        { q: 'Are concrete quality records maintained?' },
        { q: 'Are welding/NDT records maintained?' },
        { q: 'Are inspection requests (IR) raised and closed?' },
        { q: 'Is the NCR register maintained?' },
        { q: 'Are RFI records maintained?' },
        { q: 'Are as-built drawings maintained?' },
        { q: 'Are subcontractor quality records maintained?' },
        { q: 'Is supplier evaluation performed?' },
        { q: 'Are customer complaints tracked?' },
        { q: 'Are rework records maintained?' },
        { q: 'Is handover documentation complete?' },
      ]},
    ],
  },
];

async function main() {
  const totalItems = CATEGORIES.reduce((s, c) => s + c.sections.reduce((y, x) => y + x.items.length, 0), 0);
  logger.info(`Seeding ${CHECKLIST_TYPE}: ${CATEGORIES.length} categories, ${totalItems} items`);

  // Safety: never destroy real Quality audit data on a re-run.
  const respCount = (await db.query(
    `SELECT COUNT(*)::int n FROM audit_responses ar
     JOIN audit_items ai ON ar.audit_item_id = ai.id
     JOIN audit_sections s ON ai.section_id = s.id
     JOIN audit_categories c ON s.category_id = c.id
     WHERE c.type = $1`, [CHECKLIST_TYPE]
  )).rows[0].n;
  if (respCount > 0 && process.env.FORCE !== '1') {
    logger.error(`Refusing: ${respCount} audit response(s) already exist for ${CHECKLIST_TYPE} items. Re-run with FORCE=1 to wipe & reseed.`);
    process.exit(1);
  }

  await db.transaction(async (client) => {
    // Clear any existing ISO9001 checklist (FK order: items → sections → categories)
    await client.query(
      `DELETE FROM audit_items WHERE section_id IN (
         SELECT s.id FROM audit_sections s JOIN audit_categories c ON s.category_id = c.id WHERE c.type = $1)`, [CHECKLIST_TYPE]);
    await client.query(
      `DELETE FROM audit_sections WHERE category_id IN (SELECT id FROM audit_categories WHERE type = $1)`, [CHECKLIST_TYPE]);
    await client.query(`DELETE FROM audit_categories WHERE type = $1`, [CHECKLIST_TYPE]);

    let catOrder = 0;
    for (const cat of CATEGORIES) {
      catOrder += 10;
      const cr = await client.query(
        `INSERT INTO audit_categories (code, name, full_title, type, display_order, is_active)
         VALUES ($1, $2, $3, $4, $5, true) RETURNING id`,
        [cat.code, cat.name, `${cat.code}. ${cat.name}`, CHECKLIST_TYPE, catOrder]
      );
      const categoryId = cr.rows[0].id;

      let secOrder = 0;
      for (const sec of cat.sections) {
        secOrder += 1;
        const sr = await client.query(
          `INSERT INTO audit_sections (category_id, code, name, display_order)
           VALUES ($1, $2, $3, $4) RETURNING id`,
          [categoryId, sec.code, sec.name.slice(0, 255), secOrder]
        );
        const sectionId = sr.rows[0].id;

        let sr_no = 0;
        for (const it of sec.items) {
          sr_no += 1;
          await client.query(
            `INSERT INTO audit_items (section_id, sr_no, audit_point, standard_reference, evidence_required, priority, is_active, effective_from)
             VALUES ($1, $2, $3, $4, $5, 'P2', true, $6)`,
            [sectionId, sr_no, it.q, sec.code, it.ev || null, EFFECTIVE_FROM]
          );
        }
      }
    }
  });

  const cnt = await db.query(
    `SELECT (SELECT COUNT(*)::int FROM audit_categories WHERE type=$1) c,
            (SELECT COUNT(*)::int FROM audit_sections s JOIN audit_categories c ON s.category_id=c.id WHERE c.type=$1) s,
            (SELECT COUNT(*)::int FROM audit_items ai JOIN audit_sections s ON ai.section_id=s.id JOIN audit_categories c ON s.category_id=c.id WHERE c.type=$1) i`,
    [CHECKLIST_TYPE]
  );
  logger.info(`DONE ${CHECKLIST_TYPE}: categories=${cnt.rows[0].c} sections=${cnt.rows[0].s} items=${cnt.rows[0].i}`);
  process.exit(0);
}

main().catch((e) => { logger.error('Quality seed failed:', e); process.exit(1); });
