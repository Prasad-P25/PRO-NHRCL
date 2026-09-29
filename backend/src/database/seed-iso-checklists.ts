/**
 * seed-iso-checklists.ts
 * Loads the ISO 14001:2015 (Environmental / EMS) and ISO 45001:2018 (OH&S) audit
 * checklists alongside EHS + ISO 9001. Pure DML — ensures the checklist_types rows
 * exist (INSERT ... ON CONFLICT) and seeds each standard's categories/sections/items
 * with type = its code. NON-DESTRUCTIVE per standard; refuses to wipe a standard that
 * already has audit responses unless FORCE=1.
 *
 * Run (app role, from normal .env):
 *   # staging:
 *   DB_NAME=mahsr_safety_staging npx ts-node src/database/seed-iso-checklists.ts
 *   # prod:
 *   npx ts-node src/database/seed-iso-checklists.ts
 *
 * Source: `ISO14001 Checklist.pdf`, `ISO45001 checklist.pdf`. Marking is the ISO set
 * (C/NC/OFI/NA). NOTE: ISO 14001 clauses 9.1.2, 9.2, 9.3 and 10 were image-only in the
 * PDF (pages 5-6) and are reconstructed from the ISO 14001:2015 standard — verify.
 */
import { db } from './connection';
import { logger } from '../utils/logger';

const EFFECTIVE_FROM = '2000-01-01';

interface Item { q: string; ev?: string }
interface Section { code: string; name: string; items: Item[] }
interface Category { code: string; name: string; sections: Section[] }
interface Standard { code: string; name: string; categories: Category[] }

// simple check items (bullet lists) → phrased as questions
const chk = (label: string): Item => ({ q: label });

const ISO45001: Standard = {
  code: 'ISO45001', name: 'ISO 45001:2018 (OH&S)',
  categories: [
    { code: '4', name: 'Context of the Organization', sections: [
      { code: '4.1', name: 'Understanding the Organization & its Context', items: [
        { q: 'Has the organization determined relevant internal and external issues affecting OH&S?', ev: 'Context analysis / risk register' },
        { q: 'Are legal, technological, organizational and environmental conditions considered?', ev: 'Context review' },
        { q: 'Has the organization determined whether climate change is a relevant issue?', ev: 'Context analysis' },
      ]},
      { code: '4.2', name: 'Needs & Expectations of Workers & Interested Parties', items: [
        { q: 'Have relevant interested parties been identified?', ev: 'Interested-party register' },
        { q: 'Have relevant OH&S needs and expectations been determined?', ev: 'Stakeholder matrix' },
        { q: 'Have interested parties identified climate-change-related requirements, where applicable?', ev: 'Stakeholder requirements' },
      ]},
      { code: '4.3', name: 'Scope of the OHSMS', items: [
        { q: 'Is the OHSMS scope defined and documented?', ev: 'Scope statement' },
        { q: "Does the scope consider workplaces, activities, workers and contractors under the organization's control/influence?", ev: 'Scope / site verification' },
      ]},
      { code: '4.4', name: 'OHSMS', items: [
        { q: 'Has the OHSMS been established, implemented, maintained and continually improved?', ev: 'OHSMS documentation' },
      ]},
    ]},
    { code: '5', name: 'Leadership & Worker Participation', sections: [
      { code: '5.1', name: 'Leadership & Commitment', items: [
        { q: 'Does top management demonstrate leadership and commitment to OH&S?', ev: 'Management interviews / site walks' },
        { q: 'Are OH&S requirements integrated into business processes?', ev: 'Project procedures' },
        { q: 'Are adequate resources provided?', ev: 'Budget / manpower / PPE' },
        { q: 'Does management promote a positive safety culture?', ev: 'Safety meetings / observations' },
      ]},
      { code: '5.2', name: 'OH&S Policy', items: [
        { q: 'Is an OH&S Policy established and appropriate to the organization?', ev: 'Approved policy' },
        { q: 'Does the policy include commitment to eliminating hazards and reducing OH&S risks?', ev: 'Policy review' },
        { q: 'Is the policy communicated and available to workers?', ev: 'Interviews / display' },
      ]},
      { code: '5.3', name: 'Roles, Responsibilities & Authorities', items: [
        { q: 'Are OH&S roles, responsibilities and authorities defined?', ev: 'Organization chart / JD' },
        { q: 'Are responsibilities communicated to relevant personnel?', ev: 'Interviews' },
      ]},
      { code: '5.4', name: 'Consultation & Participation of Workers', items: [
        { q: 'Are workers consulted on OH&S matters?', ev: 'Safety committee / meetings' },
        { q: 'Do workers participate in hazard identification and risk assessment?', ev: 'HIRA / meeting records' },
        { q: 'Can workers report hazards and unsafe conditions without fear of retaliation?', ev: 'Interviews / reporting system' },
      ]},
    ]},
    { code: '6', name: 'Planning', sections: [
      { code: '6.1.1', name: 'Risks & Opportunities', items: [
        { q: 'Have OH&S risks and opportunities been identified?', ev: 'Risk & opportunity register' },
      ]},
      { code: '6.1.2', name: 'Hazard Identification & Assessment', items: [
        { q: 'Is there a systematic process for hazard identification?', ev: 'HIRA / JSA' },
        { q: 'Are routine and non-routine activities covered?', ev: 'Risk assessment' },
        { q: 'Are human factors considered?', ev: 'HIRA' },
        { q: 'Are contractors, visitors and other persons considered?', ev: 'Contractor HIRA' },
        { q: 'Are emergency situations considered?', ev: 'Emergency risk assessment' },
        { q: 'Are changes in processes, equipment and activities assessed?', ev: 'MOC records' },
        { q: 'Are hazards associated with workplace design, infrastructure and equipment assessed?', ev: 'HIRA / inspection' },
      ]},
      { code: '6.1.3', name: 'Legal & Other Requirements', items: [
        { q: 'Has the organization identified applicable legal and other requirements?', ev: 'Legal register' },
        { q: 'Is the legal register maintained and periodically reviewed?', ev: 'Updated register' },
      ]},
      { code: '6.1.4', name: 'Planning Action', items: [
        { q: 'Are actions planned to address identified risks and opportunities?', ev: 'Action plans' },
        { q: 'Are resources, responsibilities and completion dates defined?', ev: 'Action tracker' },
      ]},
      { code: '6.2', name: 'OH&S Objectives', items: [
        { q: 'Are measurable OH&S objectives established?', ev: 'OH&S objectives' },
        { q: 'Are objectives monitored and communicated?', ev: 'KPI dashboard' },
        { q: 'Are plans established to achieve the objectives?', ev: 'OH&S action plan' },
      ]},
    ]},
    { code: '7', name: 'Support', sections: [
      { code: '7.1', name: 'Resources', items: [ { q: 'Are adequate OH&S resources provided?', ev: 'Budget / manpower / equipment' } ]},
      { code: '7.2', name: 'Competence', items: [
        { q: 'Are competency requirements defined?', ev: 'Competency matrix' },
        { q: 'Are workers competent for assigned tasks?', ev: 'Certificates / records' },
        { q: 'Is training effectiveness evaluated?', ev: 'Evaluation records' },
      ]},
      { code: '7.3', name: 'Awareness', items: [
        { q: 'Are workers aware of the OH&S Policy?', ev: 'Worker interviews' },
        { q: 'Are workers aware of hazards and OH&S risks?', ev: 'Interviews / toolbox talks' },
        { q: 'Are workers aware of emergency procedures?', ev: 'Interviews / drills' },
      ]},
      { code: '7.4', name: 'Communication', items: [
        { q: 'Are internal and external communication processes established?', ev: 'Communication matrix' },
        { q: 'Are workers informed of relevant safety information?', ev: 'Safety alerts / meetings' },
      ]},
      { code: '7.5', name: 'Documented Information', items: [
        { q: 'Is documented information controlled?', ev: 'Document-control procedure' },
        { q: 'Are current procedures available at points of use?', ev: 'Site verification' },
        { q: 'Are records protected and retrievable?', ev: 'Records' },
      ]},
    ]},
    { code: '8', name: 'Operation', sections: [
      { code: '8.1', name: 'Operational Planning & Control', items: [
        { q: 'Are operational processes planned and controlled?', ev: 'SOP / method statement' },
        { q: 'Are controls based on the hierarchy of controls?', ev: 'HIRA / control measures' },
        { q: 'Are high-risk activities controlled through PTW where required?', ev: 'PTW records' },
        { q: 'Are JSA/HIRA available before high-risk work?', ev: 'JSA / HIRA' },
        { q: 'Are operational controls implemented at the workplace?', ev: 'Site inspection' },
        { q: 'Are changes evaluated before implementation?', ev: 'MOC' },
        { q: 'Are procurement requirements related to OH&S defined?', ev: 'Purchase specifications' },
        { q: 'Are contractors controlled and monitored?', ev: 'Contractor evaluation' },
        { q: 'Are outsourced processes appropriately controlled?', ev: 'Contracts / evaluations' },
      ]},
      { code: '8.2', name: 'Emergency Preparedness & Response', items: [
        { q: 'Have potential emergency situations been identified?', ev: 'Emergency plan' },
        { q: 'Are emergency response procedures established?', ev: 'ERP' },
        { q: 'Are emergency drills conducted?', ev: 'Drill records' },
        { q: 'Are emergency equipment and facilities maintained?', ev: 'Inspection records' },
        { q: 'Are emergency procedures communicated to workers?', ev: 'Training / induction' },
        { q: 'Are emergency plans reviewed after drills or incidents?', ev: 'Drill evaluation' },
      ]},
    ]},
    { code: '9', name: 'Performance Evaluation', sections: [
      { code: '9.1', name: 'Monitoring, Measurement, Analysis & Evaluation', items: [
        { q: 'What OH&S parameters are monitored and measured?', ev: 'KPI register / dashboard' },
        { q: 'Are leading and lagging indicators monitored?', ev: 'KPI review' },
        { q: 'Are OH&S objectives periodically evaluated?', ev: 'Inspection / audit reports' },
        { q: 'Is the effectiveness of operational controls evaluated?', ev: 'Compliance evaluation' },
      ]},
      { code: '9.1.2', name: 'Evaluation of Compliance', items: [
        { q: 'Is compliance with legal and other requirements evaluated?', ev: 'Compliance records' },
        { q: 'Are compliance results documented?', ev: 'Compliance evaluation' },
      ]},
      { code: '9.2', name: 'Internal Audit', items: [
        { q: 'Is an internal audit programme established?', ev: 'Audit programme' },
        { q: 'Are auditors competent and sufficiently impartial?', ev: 'Auditor competency' },
        { q: 'Does the audit cover ISO 45001 requirements and OHSMS processes?', ev: 'Audit reports' },
        { q: 'Are findings communicated to responsible persons?', ev: 'Audit report' },
        { q: 'Are corrective actions followed up?', ev: 'CAPA tracker' },
      ]},
      { code: '9.3', name: 'Management Review', items: [
        { q: 'Is management review conducted at planned intervals?', ev: 'Management review minutes' },
        { q: 'Are audit results, OH&S performance and compliance considered?', ev: 'Review inputs' },
        { q: 'Are decisions and actions recorded?', ev: 'Review outputs' },
      ]},
    ]},
    { code: '10', name: 'Improvement', sections: [
      { code: '10.1', name: 'General', items: [ { q: 'Are opportunities for improvement identified?', ev: 'Improvement register' } ]},
      { code: '10.2', name: 'Incident, Nonconformity & Corrective Action', items: [
        { q: 'Are incidents investigated?', ev: 'Investigation reports' },
        { q: 'Are nonconformities identified and controlled?', ev: 'NCR records' },
        { q: 'Are root causes determined?', ev: '5-Why / RCA' },
        { q: 'Are corrective actions implemented?', ev: 'CAPA' },
        { q: 'Is corrective-action effectiveness verified?', ev: 'Effectiveness review' },
        { q: 'Are HIRA and OHSMS documents updated where required?', ev: 'Revised HIRA / procedures' },
      ]},
      { code: '10.3', name: 'Continual Improvement', items: [
        { q: 'Is continual improvement demonstrated?', ev: 'Improvement records / KPIs' },
        { q: 'Are lessons learned shared across relevant activities?', ev: 'Safety alerts / meetings' },
      ]},
    ]},
    { code: 'SITE', name: 'Physical Site Audit', sections: [
      { code: 'SITE', name: 'Physical Site Audit', items: [
        'Work at Height', 'Scaffolding', 'Ladders', 'Edge Protection', 'Floor Openings', 'Lift Shafts',
        'Excavation', 'Lifting Operations', 'Electrical Safety', 'Hot Work', 'Confined Space', 'PPE',
        'Housekeeping', 'Fire Protection', 'Emergency Preparedness', 'Traffic Management', 'Plant & Machinery',
        'Chemical Management', 'Welfare Facilities', 'Contractor Safety',
        'Environmental / climate-related conditions affecting OH&S',
      ].map((a) => ({ q: `${a} — controls in place and compliant?` })) },
    ]},
  ],
};

const ISO14001: Standard = {
  code: 'ISO14001', name: 'ISO 14001:2015 (Environmental)',
  categories: [
    { code: '4', name: 'Context of the Organization', sections: [
      { code: '4.1', name: 'Understanding the Organization & its Context', items: [
        { q: 'Has the organization determined internal and external issues relevant to the EMS?', ev: 'Context analysis' },
        { q: 'Are environmental conditions affecting the organization considered?', ev: 'Context review' },
        { q: 'Are climate-related issues considered where relevant?', ev: 'Context assessment' },
      ]},
      { code: '4.2', name: 'Needs & Expectations of Interested Parties', items: [
        { q: 'Have relevant interested parties been identified?', ev: 'Interested-party register' },
        { q: 'Have relevant environmental needs and expectations been determined?', ev: 'Stakeholder matrix' },
        { q: 'Are applicable requirements of interested parties identified?', ev: 'Requirements register' },
      ]},
      { code: '4.3', name: 'Scope of the EMS', items: [
        { q: 'Is the EMS scope defined and documented?', ev: 'EMS scope' },
        { q: 'Does the scope consider activities, products, services and locations?', ev: 'Scope statement' },
      ]},
      { code: '4.4', name: 'Environmental Management System', items: [
        { q: 'Has the EMS been established, implemented, maintained and continually improved?', ev: 'EMS documentation / records' },
      ]},
    ]},
    { code: '5', name: 'Leadership', sections: [
      { code: '5.1', name: 'Leadership & Commitment', items: [
        { q: 'Does top management demonstrate leadership and commitment to environmental performance?', ev: 'Management interviews' },
        { q: 'Is environmental performance integrated into business processes?', ev: 'Procedures / objectives' },
        { q: 'Are resources provided for the EMS?', ev: 'Budget / manpower' },
        { q: 'Is continual improvement promoted?', ev: 'Management review / actions' },
      ]},
      { code: '5.2', name: 'Environmental Policy', items: [
        { q: 'Is an Environmental Policy established?', ev: 'Approved policy' },
        { q: "Is the policy appropriate to the organization's purpose and context?", ev: 'Policy' },
        { q: 'Does the policy provide a framework for environmental objectives?', ev: 'Policy / objectives' },
        { q: 'Does it include commitment to protection of the environment?', ev: 'Policy' },
        { q: 'Does it include commitment to fulfil compliance obligations?', ev: 'Policy' },
        { q: 'Does it include commitment to continual improvement?', ev: 'Policy' },
        { q: 'Is the policy communicated and available to interested parties?', ev: 'Interviews / display / website' },
      ]},
      { code: '5.3', name: 'Roles, Responsibilities & Authorities', items: [
        { q: 'Are environmental roles and responsibilities defined?', ev: 'Organization chart / JDs' },
        { q: 'Are responsibilities communicated and understood?', ev: 'Interviews' },
        { q: 'Is accountability for EMS performance assigned?', ev: 'Responsibility matrix' },
      ]},
    ]},
    { code: '6', name: 'Planning', sections: [
      { code: '6.1.1', name: 'Actions to Address Risks & Opportunities', items: [
        { q: 'Has the organization determined risks and opportunities related to the EMS?', ev: 'Risk register' },
        { q: 'Are risks related to environmental aspects and compliance obligations considered?', ev: 'Risk assessment' },
        { q: 'Are planned actions established?', ev: 'Action plan' },
      ]},
      { code: '6.1.2', name: 'Environmental Aspects', items: [
        { q: 'Has the organization established a process for identifying environmental aspects?', ev: 'Aspect register / procedure' },
        { q: 'Are environmental aspects identified for activities, products and services?', ev: 'Aspect-impact register' },
        { q: 'Are aspects associated with normal and abnormal conditions considered?', ev: 'Aspect register' },
        { q: 'Are reasonably foreseeable emergency situations considered?', ev: 'Emergency assessment' },
        { q: 'Are aspects associated with a life-cycle perspective considered?', ev: 'Life-cycle assessment' },
        { q: 'Are significant environmental aspects determined using established criteria?', ev: 'Significance evaluation' },
        { q: 'Are significant aspects communicated to relevant personnel?', ev: 'Training / awareness records' },
      ]},
      { code: '6.1.3', name: 'Compliance Obligations', items: [
        { q: 'Has the organization determined applicable environmental legal requirements?', ev: 'Legal register' },
        { q: 'Are client and contractual environmental requirements identified?', ev: 'Contract / specifications' },
        { q: 'Is access maintained to current compliance obligations?', ev: 'Legal register / updates' },
        { q: 'Are compliance obligations considered when establishing the EMS?', ev: 'EMS procedures' },
        { q: 'Are applicable permits and consents identified?', ev: 'Consent / permits' },
        { q: 'Are compliance obligations communicated to relevant personnel?', ev: 'Training / communication' },
      ]},
      { code: 'REG', name: 'Indian Environmental Regulations (check applicability)', items: [
        'Environment (Protection) Act, 1986', 'Water Act, 1974', 'Air Act, 1981',
        'Environment Clearance requirements, where applicable',
        'Construction & Demolition Waste Management Rules, 2016', 'Hazardous and Other Wastes Rules, 2016',
        'Solid Waste Management Rules, 2016', 'Plastic Waste Management Rules, where applicable',
        'Noise Pollution Rules, 2000', 'Applicable State Pollution Control Board requirements',
        'Consent / authorization conditions', 'Project-specific environmental conditions',
      ].map(chk) },
      { code: '6.1.4', name: 'Planning Action', items: [
        { q: 'Are actions planned for significant environmental aspects?', ev: 'Environmental action plan' },
        { q: 'Are actions planned for compliance obligations?', ev: 'Compliance action tracker' },
        { q: 'Are resources and responsibilities assigned?', ev: 'Action plan' },
        { q: 'Are completion dates defined?', ev: 'Action tracker' },
        { q: 'Is effectiveness of actions evaluated?', ev: 'Review records' },
      ]},
      { code: '6.2', name: 'Environmental Objectives', items: [
        { q: 'Are environmental objectives established?', ev: 'Environmental objectives' },
        { q: 'Are objectives consistent with the Environmental Policy?', ev: 'Policy / objectives' },
        { q: 'Are objectives measurable where practicable?', ev: 'KPI records' },
        { q: 'Are objectives monitored?', ev: 'KPI dashboard' },
        { q: 'Are objectives communicated?', ev: 'Meetings / notice boards' },
        { q: 'Are plans established to achieve objectives?', ev: 'Environmental programme' },
      ]},
    ]},
    { code: '7', name: 'Support', sections: [
      { code: '7.1', name: 'Resources', items: [
        { q: 'Are adequate environmental resources provided?', ev: 'Budget / manpower' },
        { q: 'Are environmental personnel competent and available?', ev: 'Organization chart' },
        { q: 'Are monitoring instruments available?', ev: 'Equipment records' },
        { q: 'Are waste-management facilities provided?', ev: 'Site inspection' },
      ]},
      { code: '7.2', name: 'Competence', items: [
        { q: 'Are environmental competency requirements defined?', ev: 'Competency matrix' },
        { q: 'Are relevant personnel trained?', ev: 'Training records' },
        { q: 'Is training effectiveness evaluated?', ev: 'Evaluation records' },
        { q: 'Are competent persons appointed for environmental activities?', ev: 'Appointment records' },
      ]},
      { code: '7.3', name: 'Awareness', items: [
        'Environmental Policy', 'Significant environmental aspects', 'Environmental responsibilities',
        'Waste segregation', 'Spill prevention', 'Emergency response', 'Consequences of non-compliance',
      ].map((t) => ({ q: `Do workers understand: ${t}?` })) },
      { code: '7.4', name: 'Communication', items: [
        { q: 'Is internal environmental communication established?', ev: 'Communication matrix' },
        { q: 'Is external communication controlled?', ev: 'Correspondence / reports' },
        { q: 'Are environmental complaints recorded and addressed?', ev: 'Complaint register' },
        { q: 'Are regulatory communications maintained?', ev: 'Authority correspondence' },
      ]},
      { code: '7.5', name: 'Documented Information', items: [
        'Environmental Policy', 'Aspect-Impact Register', 'Legal Register', 'Environmental Management Plan',
        'Monitoring Reports', 'Waste Records', 'Training Records', 'Inspection Checklists', 'Emergency Plans',
        'Audit Reports', 'Corrective Action Records',
      ].map((t) => ({ q: `Is documented information maintained: ${t}?` })) },
    ]},
    { code: '8', name: 'Operation', sections: [
      { code: '8.1', name: 'Operational Planning & Control', items: [
        { q: 'Dust — is water spraying / dust suppression in place?', ev: 'Water spraying / dust suppression' },
        { q: 'Waste — is segregation at source done?', ev: 'Segregation at source' },
        { q: 'C&D Waste — is authorized collection/disposal used?', ev: 'Authorized collection/disposal' },
        { q: 'Hazardous Waste — is proper storage and disposal ensured?', ev: 'Proper storage and disposal' },
        { q: 'Oil/Fuel — is bunded and secure storage provided?', ev: 'Bunded and secure storage' },
        { q: 'Chemicals — are labelling and SDS available?', ev: 'Labelling and SDS availability' },
        { q: 'Spill Control — are spill kits available?', ev: 'Spill kits available' },
        { q: 'Noise — are noise controls and monitoring in place?', ev: 'Noise controls and monitoring' },
        { q: 'Air Emissions — are DG/equipment controls in place?', ev: 'DG/equipment controls' },
        { q: 'Water — are water consumption controls in place?', ev: 'Water consumption controls' },
        { q: 'Wastewater — is sewage/wastewater managed?', ev: 'Sewage/wastewater management' },
        { q: 'Soil — is contamination prevented?', ev: 'Prevention of contamination' },
        { q: 'Housekeeping — is environmental housekeeping maintained?', ev: 'Environmental housekeeping' },
        { q: 'Contractors — are environmental requirements communicated?', ev: 'Requirements communicated' },
        { q: 'Procurement — are environmental criteria considered?', ev: 'Environmental criteria considered' },
        { q: 'Are environmental considerations addressed across design, procurement, construction, use and end-of-life/disposal (life-cycle)?', ev: 'Life-cycle assessment' },
      ]},
      { code: '8.2', name: 'Emergency Preparedness & Response', items: [
        { q: 'Are emergency situations identified (oil/diesel spill, chemical spill, firewater contamination, sewage overflow, major dust release, accidental discharge, flooding, environmental incident)?', ev: 'Emergency plan' },
        { q: 'Are spill kits available?', ev: 'Spill kits' },
        { q: 'Are emergency contacts displayed?', ev: 'Emergency contacts' },
        { q: 'Are personnel trained for environmental emergencies?', ev: 'Trained personnel' },
        { q: 'Are mock drills conducted?', ev: 'Mock drills' },
        { q: 'Is incident reporting in place?', ev: 'Incident reporting' },
        { q: 'Is post-drill evaluation done and corrective actions taken?', ev: 'Post-drill evaluation' },
      ]},
    ]},
    { code: '9', name: 'Performance Evaluation', sections: [
      { code: '9.1', name: 'Monitoring, Measurement, Analysis & Evaluation', items: [
        { q: 'Is ambient air quality monitored?', ev: 'Monitoring reports' },
        { q: 'Is noise monitored?', ev: 'Noise monitoring' },
        { q: 'Is water quality monitored?', ev: 'Laboratory reports' },
        { q: 'Is waste generation tracked?', ev: 'Waste records' },
        { q: 'Is environmental performance evaluated against criteria?', ev: 'Analysis reports' },
      ]},
      { code: '9.1.2', name: 'Evaluation of Compliance', items: [
        { q: 'Is compliance with legal and other requirements evaluated?', ev: 'Compliance evaluation' },
        { q: 'Are compliance results and status documented and maintained?', ev: 'Compliance records' },
      ]},
      { code: '9.2', name: 'Internal Audit', items: [
        { q: 'Is an internal audit programme established?', ev: 'Audit programme' },
        { q: 'Are audit criteria and scope defined?', ev: 'Audit plan' },
        { q: 'Are auditors objective and impartial?', ev: 'Auditor competency' },
        { q: 'Are audit results reported to management?', ev: 'Audit reports' },
        { q: 'Are corrective actions tracked to closure?', ev: 'CAPA tracker' },
      ]},
      { code: '9.3', name: 'Management Review', items: [
        { q: 'Is management review conducted at planned intervals?', ev: 'Review minutes' },
        { q: 'Are EMS performance, compliance status, aspects and objectives reviewed?', ev: 'Review inputs' },
        { q: 'Are decisions, actions and improvement opportunities recorded?', ev: 'Review outputs' },
      ]},
    ]},
    { code: '10', name: 'Improvement', sections: [
      { code: '10.1', name: 'General', items: [ { q: 'Are opportunities for improvement identified and implemented?', ev: 'Improvement records' } ]},
      { code: '10.2', name: 'Nonconformity & Corrective Action', items: [
        { q: 'Are nonconformities identified and controlled?', ev: 'NCR records' },
        { q: 'Is action taken to control and correct them?', ev: 'Correction records' },
        { q: 'Are root causes determined?', ev: 'RCA' },
        { q: 'Are corrective actions implemented?', ev: 'CAPA' },
        { q: 'Is effectiveness of corrective actions reviewed?', ev: 'Effectiveness review' },
        { q: 'Is the EMS updated where required?', ev: 'Updated EMS documents' },
      ]},
      { code: '10.3', name: 'Continual Improvement', items: [
        { q: 'Is the suitability, adequacy and effectiveness of the EMS continually improved?', ev: 'Improvement records / KPIs' },
      ]},
    ]},
  ],
};

const STANDARDS: Standard[] = [ISO45001, ISO14001];

async function seedOne(std: Standard) {
  const total = std.categories.reduce((s, c) => s + c.sections.reduce((y, x) => y + x.items.length, 0), 0);
  logger.info(`Seeding ${std.code}: ${std.categories.length} categories, ${total} items`);

  const respCount = (await db.query(
    `SELECT COUNT(*)::int n FROM audit_responses ar
     JOIN audit_items ai ON ar.audit_item_id = ai.id
     JOIN audit_sections s ON ai.section_id = s.id
     JOIN audit_categories c ON s.category_id = c.id
     WHERE c.type = $1`, [std.code]
  )).rows[0].n;
  if (respCount > 0 && process.env.FORCE !== '1') {
    logger.warn(`Skipping ${std.code}: ${respCount} response(s) already exist. Use FORCE=1 to wipe & reseed.`);
    return;
  }

  await db.transaction(async (client) => {
    // Ensure the registry row exists (family ISO).
    await client.query(
      `INSERT INTO checklist_types (code, name, family, display_order)
       VALUES ($1, $2, 'ISO', $3) ON CONFLICT (code) DO UPDATE SET name = EXCLUDED.name`,
      [std.code, std.name, std.code === 'ISO45001' ? 30 : 40]
    );

    await client.query(
      `DELETE FROM audit_items WHERE section_id IN (
         SELECT s.id FROM audit_sections s JOIN audit_categories c ON s.category_id = c.id WHERE c.type = $1)`, [std.code]);
    await client.query(`DELETE FROM audit_sections WHERE category_id IN (SELECT id FROM audit_categories WHERE type = $1)`, [std.code]);
    await client.query(`DELETE FROM audit_categories WHERE type = $1`, [std.code]);

    let catOrder = 0;
    for (const cat of std.categories) {
      catOrder += 10;
      const cr = await client.query(
        `INSERT INTO audit_categories (code, name, full_title, type, display_order, is_active)
         VALUES ($1, $2, $3, $4, $5, true) RETURNING id`,
        [cat.code, cat.name, `${cat.code}. ${cat.name}`, std.code, catOrder]
      );
      const categoryId = cr.rows[0].id;
      let secOrder = 0;
      for (const sec of cat.sections) {
        secOrder += 1;
        const sr = await client.query(
          `INSERT INTO audit_sections (category_id, code, name, display_order) VALUES ($1,$2,$3,$4) RETURNING id`,
          [categoryId, sec.code, sec.name.slice(0, 255), secOrder]
        );
        const sectionId = sr.rows[0].id;
        let n = 0;
        for (const it of sec.items) {
          n += 1;
          await client.query(
            `INSERT INTO audit_items (section_id, sr_no, audit_point, standard_reference, evidence_required, priority, is_active, effective_from)
             VALUES ($1,$2,$3,$4,$5,'P2',true,$6)`,
            [sectionId, n, it.q, sec.code, it.ev || null, EFFECTIVE_FROM]
          );
        }
      }
    }
  });

  const cnt = await db.query(
    `SELECT (SELECT COUNT(*)::int FROM audit_categories WHERE type=$1) c,
            (SELECT COUNT(*)::int FROM audit_sections s JOIN audit_categories c ON s.category_id=c.id WHERE c.type=$1) s,
            (SELECT COUNT(*)::int FROM audit_items ai JOIN audit_sections s ON ai.section_id=s.id JOIN audit_categories c ON s.category_id=c.id WHERE c.type=$1) i`,
    [std.code]
  );
  logger.info(`DONE ${std.code}: categories=${cnt.rows[0].c} sections=${cnt.rows[0].s} items=${cnt.rows[0].i}`);
}

async function main() {
  for (const std of STANDARDS) await seedOne(std);
  process.exit(0);
}

main().catch((e) => { logger.error('ISO seed failed:', e); process.exit(1); });
