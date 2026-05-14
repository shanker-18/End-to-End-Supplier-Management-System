import { supabase } from './supabaseClient';

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL || 'http://localhost:8000';

const amountFields = ['amount_due', 'due_amount', 'balance_due', 'total_amount', 'grand_total', 'total', 'amount'];

const closedStatuses = ['paid', 'completed', 'closed', 'resolved'];

const safeMessage = (error, fallback) => error?.message || fallback;

const normalizeResourceUrl = (value) => {
  const raw = String(value || '').trim();
  if (!raw) {
    return '';
  }

  if (/^https?:\/\//i.test(raw)) {
    return raw;
  }

  if (raw.startsWith('//')) {
    return `https:${raw}`;
  }

  if (raw.includes('.supabase.co/')) {
    return `https://${raw.replace(/^\/+/, '')}`;
  }

  return raw;
};

const isMissingColumnError = (error) => {
  const message = String(error?.message || error || '').toLowerCase();
  return (
    message.includes('could not find the') ||
    message.includes('column') ||
    message.includes('schema cache') ||
    message.includes('pgrst')
  );
};

const parseAmount = (record) => {
  for (const field of amountFields) {
    const value = Number(record?.[field]);
    if (!Number.isNaN(value) && Number.isFinite(value)) {
      return value;
    }
  }

  return 0;
};

const normalizeStatus = (value) => String(value || '').trim().toLowerCase();

const parseContext = (value) => {
  if (!value) {
    return null;
  }

  try {
    return typeof value === 'string' ? JSON.parse(value) : value;
  } catch {
    return null;
  }
};

const normalizeGovernmentId = (value) => String(value || '').replace(/[^a-zA-Z0-9]/g, '').toUpperCase();
const normalizeAccountNumber = (value) => String(value || '').replace(/\s+/g, '');
const normalizeIfscCode = (value) => String(value || '').replace(/\s+/g, '').toUpperCase();

const normalizePersonName = (value) =>
  String(value || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9 ]/g, ' ')
    .replace(/\s+/g, ' ');

const compactPersonName = (value) => normalizePersonName(value).replace(/\s+/g, '');

const nameTokens = (value) => normalizePersonName(value).split(' ').filter(Boolean);

const namesMatchForVerification = (left, right) => {
  const leftNormalized = normalizePersonName(left);
  const rightNormalized = normalizePersonName(right);
  if (!leftNormalized || !rightNormalized) {
    return false;
  }

  if (leftNormalized === rightNormalized) {
    return true;
  }

  if (compactPersonName(leftNormalized) === compactPersonName(rightNormalized)) {
    return true;
  }

  const leftParts = nameTokens(leftNormalized);
  const rightParts = nameTokens(rightNormalized);
  if (!leftParts.length || !rightParts.length) {
    return false;
  }

  if (leftParts[0] !== rightParts[0]) {
    return false;
  }

  const leftRemainder = leftParts.slice(1).join('');
  const rightRemainder = rightParts.slice(1).join('');
  const leftInitials = leftParts.slice(1).map((part) => part[0]).join('');
  const rightInitials = rightParts.slice(1).map((part) => part[0]).join('');

  return leftRemainder === rightRemainder || leftRemainder === rightInitials || rightRemainder === leftInitials || leftInitials === rightInitials;
};

const buildVerificationDetails = ({ profileName, idName, expectedId, submittedGovernmentId, proofType }) => {
  const mismatches = [];

  if (!namesMatchForVerification(profileName, idName)) {
    mismatches.push(
      `Name mismatch: supplier profile has "${profileName || '-'}" but the uploaded ${
        proofType === 'pan' ? 'PAN' : 'Aadhaar'
      } proof was entered as "${idName || '-'}".`
    );
  }

  if (expectedId !== submittedGovernmentId) {
    mismatches.push(
      `ID number mismatch: supplier profile has "${expectedId || '-'}" but the uploaded ${
        proofType === 'pan' ? 'PAN' : 'Aadhaar'
      } number was entered as "${submittedGovernmentId || '-'}".`
    );
  }

  return {
    verificationMatches: mismatches.length === 0,
    verificationMessage:
      mismatches.length === 0
        ? 'Government ID details matched the submitted supplier profile.'
        : mismatches.join(' '),
  };
};

const uploadSupplierVerificationProof = async ({ file, userId, proofType }) => {
  if (!file) {
    return { publicUrl: '', error: 'Upload Aadhaar or PAN proof before saving the supplier profile.' };
  }

  try {
    const {
      data: { session },
    } = await supabase.auth.getSession();

    if (!session?.user?.id) {
      throw new Error('You must be signed in to upload the government ID proof.');
    }

    const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, '-');
    const normalizedProofType = String(proofType || 'proof').trim().toLowerCase() || 'proof';
    const ownerId = session.user.id || String(userId || 'unknown');
    const path = `supplier-verification/${ownerId}/${normalizedProofType}-${Date.now()}-${safeName}`;

    const { error: uploadError } = await supabase.storage.from('invoices').upload(path, file, {
      cacheControl: '3600',
      upsert: false,
    });

    if (uploadError) {
      throw uploadError;
    }

    const {
      data: { publicUrl },
    } = supabase.storage.from('invoices').getPublicUrl(path);

    return { publicUrl: normalizeResourceUrl(publicUrl), error: null };
  } catch (error) {
    return { publicUrl: '', error: safeMessage(error, 'Unable to upload the government ID proof.') };
  }
};

const uploadPaymentProof = async ({ file, supplierUserId, invoiceNumber }) => {
  if (!file) {
    return { publicUrl: '', error: 'Upload the payment proof before confirming payment.' };
  }

  try {
    const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, '-');
    const path = `supplier-payments/${supplierUserId || 'unknown'}/${invoiceNumber || 'invoice'}-${Date.now()}-${safeName}`;
    const { error: uploadError } = await supabase.storage.from('invoices').upload(path, file, {
      cacheControl: '3600',
      upsert: false,
    });

    if (uploadError) {
      throw uploadError;
    }

    const {
      data: { publicUrl },
    } = supabase.storage.from('invoices').getPublicUrl(path);

    return { publicUrl: normalizeResourceUrl(publicUrl), error: null };
  } catch (error) {
    return { publicUrl: '', error: safeMessage(error, 'Payment proof upload failed.') };
  }
};

const verifyPaymentProof = async ({ paidAmount, accountNumber, ifscCode, paymentReference, file }) => {
  if (!file) {
    return { error: 'Upload the payment proof before confirming payment.' };
  }
  return { error: null };
};

const buildProfileContextMap = (tickets) => {
  const latestByUserId = new Map();

  (tickets || []).forEach((ticket) => {
    if (!ticket?.user_id || latestByUserId.has(String(ticket.user_id))) {
      return;
    }

    const context = parseContext(ticket.context);
    if (context) {
      latestByUserId.set(String(ticket.user_id), context);
    }
  });

  return latestByUserId;
};

const normalizeInvoiceTicket = (ticket) => {
  const context = parseContext(ticket?.context) || {};
  return {
    id: `ticket-${ticket.id}`,
    source: 'support_ticket',
    ticket_id: ticket.id,
    request_ticket_id: context.request_ticket_id || null,
    supplier_id: context.supplier_id || context.supplier_user_id || ticket.user_id || '-',
    supplier_user_id: context.supplier_user_id || ticket.user_id || '',
    supplier_name: context.supplier_name || 'Unknown Supplier',
    invoice_number: context.invoice_number || context.po_number || `TICKET-${ticket.id}`,
    po_number: context.po_number || '-',
    item_code: context.item_code || context.request_title || '-',
    quantity: Number(context.quantity || 0),
    unit_price: Number(context.unit_price || 0),
    subtotal: Number(context.subtotal || 0),
    cgst: Number(context.cgst || 0),
    sgst: Number(context.sgst || 0),
    total_amount: Number(context.total_amount || context.total || 0),
    amount_due: Number(context.total_amount || context.total || 0),
    status: context.status || 'submitted',
    fraud_status: context.fraud_status || 'review',
    fraud_reason: context.fraud_reason || '',
    request_title: context.request_title || '',
    summary: context.summary || '',
    notes: context.notes || '',
    attachment_url: normalizeResourceUrl(context.attachment_url),
    created_at: ticket.created_at,
  };
};

const mergeInvoiceRecords = (invoiceRows, invoiceSubmissions) => {
  const merged = new Map();

  [...invoiceRows, ...invoiceSubmissions].forEach((record) => {
    const key = String(record?.invoice_number || record?.po_number || record?.id || Math.random());
    const existing = merged.get(key) || {};
    merged.set(key, {
      ...existing,
      ...record,
      supplier_name: record?.supplier_name || existing?.supplier_name || '-',
      fraud_status: record?.fraud_status || existing?.fraud_status || '',
      fraud_reason: record?.fraud_reason || existing?.fraud_reason || '',
      attachment_url: normalizeResourceUrl(record?.attachment_url || existing?.attachment_url),
      summary: record?.summary || existing?.summary || '',
      notes: record?.notes || existing?.notes || '',
      request_title: record?.request_title || existing?.request_title || '',
      supplier_user_id: record?.supplier_user_id || existing?.supplier_user_id || '',
      ticket_id: record?.ticket_id || existing?.ticket_id || null,
      request_ticket_id: record?.request_ticket_id || existing?.request_ticket_id || null,
    });
  });

  return Array.from(merged.values());
};

const countRows = async (table) => {
  try {
    const { count, error } = await supabase.from(table).select('*', { count: 'exact', head: true });

    if (error) {
      throw error;
    }

    return { count: count ?? 0, error: null };
  } catch (error) {
    return { count: 0, error: safeMessage(error, `Unable to count rows in ${table}.`) };
  }
};

const getRows = async (table, limit = 10) => {
  try {
    const { data, error } = await supabase
      .from(table)
      .select('*')
      .order('created_at', { ascending: false })
      .limit(limit);

    if (error) {
      throw error;
    }

    return { data: data || [], error: null };
  } catch (error) {
    return { data: [], error: safeMessage(error, `Unable to fetch rows from ${table}.`) };
  }
};

export const createRfp = async (rfpData) => {
  try {
    const { data, error } = await supabase
      .from('rfps')
      .insert([rfpData])
      .select();

    if (error) throw error;
    return { data, error: null };
  } catch (error) {
    return { data: null, error: error.message };
  }
};

export const getAdminOverview = async () => {
  const [
    supplierCountResult,
    rfpResult,
    invoiceResult,
    supplierResult,
    supplierProfileTicketResult,
    supportTicketResult,
    disputeResult,
  ] = await Promise.all([
    countRows('suppliers'),
    getRows('rfps', 50),
    getRows('invoices', 50),
    getRows('suppliers', 200),
    supabase
      .from('support_tickets')
      .select('*')
      .eq('intent', 'supplier_profile_details')
      .order('created_at', { ascending: false })
      .limit(200)
      .then(({ data, error }) => ({ data: data || [], error: error ? safeMessage(error, 'Unable to load supplier payment details.') : null }))
      .catch((error) => ({ data: [], error: safeMessage(error, 'Unable to load supplier payment details.') })),
    getRows('support_tickets', 12),
    getRows('disputes', 12),
  ]);

  const rfps = rfpResult.data || [];
  const invoiceRows = invoiceResult.data || [];
  const supplierProfileMap = buildProfileContextMap(supplierProfileTicketResult.data || []);
  const suppliers = (supplierResult.data || []).map((supplier) => ({
    ...supplier,
    ...(supplierProfileMap.get(String(supplier.user_id || '')) || {}),
  }));
  const supportTickets = supportTicketResult.data || [];
  const invoiceSubmissions = supportTickets
    .filter((item) => item.intent === 'supplier_invoice_submission')
    .map(normalizeInvoiceTicket);

  const supportCases = [...supportTickets, ...(disputeResult.data || [])]
    .sort((left, right) => new Date(right.created_at || 0).getTime() - new Date(left.created_at || 0).getTime())
    .slice(0, 12);

  const invoices = mergeInvoiceRecords(invoiceRows, invoiceSubmissions).sort(
    (left, right) => new Date(right.created_at || 0).getTime() - new Date(left.created_at || 0).getTime()
  );

  const activeOrders = rfps.filter((rfp) => !closedStatuses.includes(normalizeStatus(rfp.status))).length;
  const pendingInvoices = invoices.filter((invoice) => !closedStatuses.includes(normalizeStatus(invoice.status))).length;
  const paymentsDue = invoices
    .filter((invoice) => !closedStatuses.includes(normalizeStatus(invoice.status)))
    .reduce((sum, invoice) => sum + parseAmount(invoice), 0);

  const warnings = [
    supplierCountResult.error,
    rfpResult.error,
    invoiceResult.error,
    supplierResult.error,
    supportTicketResult.error,
    disputeResult.error,
    supplierProfileTicketResult.error,
  ].filter(Boolean);

  return {
    data: {
      stats: [
        { title: 'Total Suppliers', value: String(supplierCountResult.count || suppliers.length || 0) },
        { title: 'Active Orders', value: String(activeOrders) },
        { title: 'Pending Invoices', value: String(pendingInvoices) },
        { title: 'Payments Due', value: paymentsDue },
      ],
      rfps,
      suppliers,
      invoices,
      supportCases,
      warnings,
    },
    error: null,
  };
};

export const getAllRfps = async () => {
  try {
    const { data, error } = await supabase
      .from('rfps')
      .select('*')
      .order('created_at', { ascending: false });

    if (error) throw error;
    return { data, error: null };
  } catch (error) {
    return { data: null, error: error.message };
  }
};

export const getSupplierRecommendations = async (payload) => {
  try {
    const response = await fetch(`${API_BASE_URL}/recommend-suppliers`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    });

    if (!response.ok) {
      let errorMessage = 'Recommendation request failed.';
      try {
        const errorBody = await response.json();
        errorMessage = errorBody.detail || errorBody.message || errorMessage;
      } catch {
        // Keep fallback message.
      }

      throw new Error(errorMessage);
    }

    const data = await response.json();
    return { data: data.recommendations || [], error: null };
  } catch (error) {
    return { data: [], error: safeMessage(error, 'Unable to fetch supplier recommendations.') };
  }
};

const buildLocalInvoiceDraft = (payload) => {
  const quantity = Number(payload.requested_quantity || 0);
  const unitPrice = Number(payload.unit_price || 0);
  const cgst = Number(payload.cgst || 0);
  const sgst = Number(payload.sgst || 0);
  const subtotal = quantity * unitPrice;
  const totalAmount = subtotal + cgst + sgst;
  const requestToken = String(payload.request_title || 'INV')
    .replace(/[^a-zA-Z0-9]/g, '')
    .slice(0, 6)
    .toUpperCase();
  const invoiceNumber = `INV-${requestToken || 'GEN'}-${Date.now().toString().slice(-6)}`;

  return {
    invoice_number: invoiceNumber,
    po_number: payload.po_number || `PO-${Date.now().toString().slice(-5)}`,
    item_code: payload.item_code || requestToken || 'ITEM',
    quantity,
    unit_price: unitPrice,
    subtotal,
    cgst,
    sgst,
    total_amount: totalAmount,
    notes: payload.notes || '',
    summary: `Draft invoice prepared for ${payload.request_title || 'the requested item'} from ${payload.company_name || payload.supplier_name || 'the supplier'}.`,
    generated_via: 'local-fallback',
  };
};

export const generateSupplierInvoiceDraft = async (payload) => {
  try {
    const response = await fetch(`${API_BASE_URL}/generate-supplier-invoice`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    });

    if (!response.ok) {
      let errorMessage = 'Invoice generation failed.';
      try {
        const errorBody = await response.json();
        errorMessage = errorBody.detail || errorBody.message || errorMessage;
      } catch {
        // Keep fallback message.
      }

      throw new Error(errorMessage);
    }

    const data = await response.json();
    return { data: data.invoice || null, error: null };
  } catch (error) {
    return {
      data: buildLocalInvoiceDraft(payload),
      error: null,
      warning: safeMessage(
        error,
        'Gemini invoice service is unreachable, so a local draft was generated instead.'
      ),
    };
  }
};

export const sendRfpToSupplier = async ({ rfp, supplier }) => {
  try {
    if (!supplier?.user_id) {
      throw new Error('This supplier does not have a linked login account yet.');
    }

    const requestLabel = rfp?.product_name || rfp?.title || 'Requested item';
    const requestId = rfp?.id ? `REQ-${String(rfp.id).slice(0, 8).toUpperCase()}` : 'REQ';
    const { data, error } = await supabase
      .from('support_tickets')
      .insert([
        {
          user_id: supplier.user_id,
          role: 'admin_request',
          query: `${requestId}: ${requestLabel} (${rfp?.quantity || 0} units)`,
          response: `Admin sent ${requestId} to ${supplier.company_name || supplier.full_name || supplier.email || 'supplier'}.`,
          intent: 'rfp_assignment',
          context: JSON.stringify({
            rfp_id: rfp?.id || null,
            supplier_id: supplier?.id || null,
            supplier_name: supplier?.company_name || supplier?.full_name || supplier?.email || 'Supplier',
            product_name: requestLabel,
            quantity: rfp?.quantity || 0,
            category: rfp?.category || 'General',
            description: rfp?.description || '',
            status: rfp?.status || 'open',
          }),
        },
      ])
      .select();

    if (error) {
      throw error;
    }

    return { data, error: null };
  } catch (error) {
    return { data: null, error: safeMessage(error, 'Unable to send the request to the supplier.') };
  }
};

export const getSupplierRequests = async (userId) => {
  try {
    const { data, error } = await supabase
      .from('support_tickets')
      .select('*')
      .eq('user_id', userId)
      .eq('intent', 'rfp_assignment')
      .order('created_at', { ascending: false });

    if (error) {
      throw error;
    }

    const normalized = (data || []).map((item) => {
      let parsedContext = null;
      try {
        parsedContext = item.context ? JSON.parse(item.context) : null;
      } catch {
        parsedContext = null;
      }

      return {
        ...item,
        parsedContext,
      };
    });

    return { data: normalized, error: null };
  } catch (error) {
    return { data: [], error: safeMessage(error, 'Unable to load supplier requests.') };
  }
};

export const getSupplierSubmittedInvoices = async (userId) => {
  try {
    const { data, error } = await supabase
      .from('support_tickets')
      .select('*')
      .eq('user_id', userId)
      .eq('intent', 'supplier_invoice_submission')
      .order('created_at', { ascending: false });

    if (error) {
      throw error;
    }

    const normalized = (data || []).map((item) => ({
      ...item,
      parsedContext: parseContext(item.context) || null,
    }));

    return { data: normalized, error: null };
  } catch (error) {
    return { data: [], error: safeMessage(error, 'Unable to load submitted supplier invoices.') };
  }
};

export const getSupplierNotifications = async (userId) => {
  try {
    const { data, error } = await supabase
      .from('support_tickets')
      .select('*')
      .eq('user_id', userId)
      .in('intent', ['supplier_order_confirmed', 'supplier_payment_confirmed'])
      .order('created_at', { ascending: false });

    if (error) {
      throw error;
    }

    return {
      data: (data || []).map((item) => ({
        ...item,
        parsedContext: parseContext(item.context) || null,
      })),
      error: null,
    };
  } catch (error) {
    return { data: [], error: safeMessage(error, 'Unable to load supplier notifications.') };
  }
};

export const getSupplierProfile = async (userId) => {
  try {
    const [{ data: supplierRow, error: supplierError }, { data: profileTickets, error: profileTicketError }] = await Promise.all([
      supabase
        .from('suppliers')
        .select('*')
        .eq('user_id', userId)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle(),
      supabase
        .from('support_tickets')
        .select('intent, context, created_at')
        .eq('user_id', userId)
        .in('intent', ['supplier_profile_details', 'supplier_verification_details'])
        .order('created_at', { ascending: false }),
    ]);

    if (supplierError) {
      throw supplierError;
    }

    if (profileTicketError) {
      throw profileTicketError;
    }

    const mergedContext = [...(profileTickets || [])].reverse().reduce((accumulator, ticket) => {
      const context = parseContext(ticket.context);
      return context ? { ...accumulator, ...context } : accumulator;
    }, {});

    return {
      data: supplierRow
        ? {
            ...supplierRow,
            ...mergedContext,
            govt_proof_url: normalizeResourceUrl(mergedContext?.govt_proof_url || supplierRow?.govt_proof_url),
          }
        : mergedContext && Object.keys(mergedContext).length
          ? {
              ...mergedContext,
              govt_proof_url: normalizeResourceUrl(mergedContext?.govt_proof_url),
            }
          : null,
      error: null,
    };
  } catch (error) {
    return { data: null, error: safeMessage(error, 'Unable to load supplier profile.') };
  }
};

export const saveSupplierProfile = async (profile) => {
  try {
    const { data: existing, error: lookupError } = await supabase
      .from('suppliers')
      .select('id')
      .eq('user_id', profile.user_id)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    if (lookupError) {
      throw lookupError;
    }

    const proofType = String(profile.govt_id_type || '').trim().toLowerCase();
    const profileName = normalizePersonName(profile.full_name);
    const idName = normalizePersonName(profile.govt_id_name);
    const panNumber = normalizeGovernmentId(profile.pan_number);
    const aadhaarNumber = normalizeGovernmentId(profile.aadhaar_number);
    const submittedGovernmentId = normalizeGovernmentId(profile.govt_id_number);
    const existingProofUrl = normalizeResourceUrl(profile.govt_proof_url);

    if (!proofType || !['pan', 'aadhaar'].includes(proofType)) {
      throw new Error('Select a government proof type: Aadhaar or PAN.');
    }

    if (!profile.govt_id_name?.trim()) {
      throw new Error(`Enter the name exactly as printed on the uploaded ${proofType === 'pan' ? 'PAN' : 'Aadhaar'} proof.`);
    }

    if (!submittedGovernmentId) {
      throw new Error(`Enter the ${proofType === 'pan' ? 'PAN' : 'Aadhaar'} number from the uploaded proof.`);
    }

    const expectedId = proofType === 'pan' ? panNumber : aadhaarNumber;
    if (!expectedId) {
      throw new Error(`Enter the supplier's ${proofType === 'pan' ? 'PAN' : 'Aadhaar'} number before saving.`);
    }

    let proofPublicUrl = existingProofUrl;
    let proofFileName = '';

    if (profile.govt_proof_file) {
      const proofUpload = await uploadSupplierVerificationProof({
        file: profile.govt_proof_file,
        userId: profile.user_id,
        proofType,
      });

      if (proofUpload.error) {
        throw new Error(proofUpload.error);
      }

      proofPublicUrl = proofUpload.publicUrl;
      proofFileName = profile.govt_proof_file?.name || '';
    } else if (!existingProofUrl) {
      throw new Error('Upload Aadhaar or PAN proof before saving the supplier profile.');
    }

    const { verificationMatches, verificationMessage } = buildVerificationDetails({
      profileName,
      idName,
      expectedId,
      submittedGovernmentId,
      proofType,
    });
    const verificationStatus = verificationMatches ? 'verified' : 'reupload_required';
    const supplierStatus = verificationMatches ? 'verified_supplier' : 'reupload_required';

    const payload = {
      user_id: profile.user_id,
      full_name: profile.full_name,
      company_name: profile.company_name,
      email: profile.email,
      phone: profile.phone,
      category: profile.category || 'General',
      specialization: profile.specialization || profile.category || 'General',
      status: supplierStatus,
      verification_status: verificationStatus,
      address: profile.address || '',
      gst_number: profile.gst_number || '',
      pan_number: profile.pan_number || '',
      aadhaar_number: profile.aadhaar_number || '',
      govt_id_type: proofType,
      govt_id_name: profile.govt_id_name || '',
      govt_id_number: submittedGovernmentId,
      govt_proof_url: proofPublicUrl,
      bank_name: profile.bank_name || '',
      account_number: profile.account_number || '',
      ifsc_code: profile.ifsc_code || '',
      payment_terms: profile.payment_terms || '',
      verification_message: verificationMessage,
    };

    const query = existing?.id
      ? supabase.from('suppliers').update(payload).eq('id', existing.id).select().single()
      : supabase.from('suppliers').insert([payload]).select().single();

    const { data, error } = await query;

    if (error) {
      throw error;
    }

    await supabase.from('support_tickets').insert([
      {
        user_id: profile.user_id,
        role: 'supplier_profile',
        query: `Supplier profile saved for ${profile.company_name}`,
        response: 'Supplier profile snapshot stored for future admin context.',
        intent: 'supplier_profile_details',
        context: JSON.stringify({
          full_name: profile.full_name,
          company_name: profile.company_name,
          email: profile.email,
          phone: profile.phone,
          category: profile.category || 'General',
          specialization: profile.specialization || profile.category || 'General',
          address: profile.address || '',
          gst_number: profile.gst_number || '',
          pan_number: profile.pan_number || '',
          aadhaar_number: profile.aadhaar_number || '',
          bank_name: profile.bank_name || '',
          account_number: profile.account_number || '',
          ifsc_code: profile.ifsc_code || '',
          payment_terms: profile.payment_terms || '',
        }),
      },
      {
        user_id: profile.user_id,
        role: 'supplier_verification',
        query: `${proofType === 'pan' ? 'PAN' : 'Aadhaar'} proof submitted for supplier verification`,
        response: verificationMatches
          ? 'Government ID details matched the supplier profile. Supplier is verified.'
          : 'Government ID details did not match the supplier profile. Reupload is required.',
        intent: 'supplier_verification_details',
        context: JSON.stringify({
          govt_id_type: proofType,
          govt_id_name: profile.govt_id_name || '',
          govt_id_number: submittedGovernmentId,
          aadhaar_number: profile.aadhaar_number || '',
          pan_number: profile.pan_number || '',
          govt_proof_url: proofPublicUrl,
          govt_proof_file_name: proofFileName,
          verification_status: verificationStatus,
          status: supplierStatus,
          verification_message: verificationMessage,
        }),
      },
    ]);

    return {
      data: {
        ...data,
        aadhaar_number: profile.aadhaar_number || '',
        govt_id_type: proofType,
        govt_id_name: profile.govt_id_name || '',
        govt_id_number: submittedGovernmentId,
        govt_proof_url: proofPublicUrl,
        verification_status: verificationStatus,
        status: supplierStatus,
        verification_message: verificationMessage,
        bank_name: profile.bank_name || '',
        account_number: profile.account_number || '',
        ifsc_code: profile.ifsc_code || '',
        payment_terms: profile.payment_terms || '',
      },
      error: null,
    };
  } catch (error) {
    return { data: null, error: safeMessage(error, 'Unable to save supplier profile.') };
  }
};

const buildFraudAssessment = (invoice, requestContext = {}) => {
  const quantity = Number(invoice.quantity || 0);
  const unitPrice = Number(invoice.unit_price || 0);
  const subtotal = Number(invoice.subtotal || 0);
  const cgst = Number(invoice.cgst || 0);
  const sgst = Number(invoice.sgst || 0);
  const total = Number(invoice.total_amount || 0);
  const expectedQuantity = Number(requestContext.quantity || 0);
  const expectedSubtotal = quantity * unitPrice;
  const expectedTotal = subtotal + cgst + sgst;
  const findings = [];

  if (quantity <= 0) {
    findings.push('Quantity must be greater than zero.');
  }

  if (unitPrice <= 0) {
    findings.push('Unit price must be greater than zero.');
  }

  if (expectedQuantity > 0 && Math.abs(expectedQuantity - quantity) > 0.0001) {
    findings.push(`Quantity mismatch: requested ${expectedQuantity}, submitted ${quantity}.`);
  }

  if (Math.abs(expectedSubtotal - subtotal) > 0.5) {
    findings.push('Subtotal does not match quantity multiplied by unit price.');
  }

  if (Math.abs(expectedTotal - total) > 0.5) {
    findings.push('Total does not match subtotal plus GST values.');
  }

  if (!invoice.invoice_number?.trim()) {
    findings.push('Invoice number is missing.');
  }

  return {
    fraud_status: findings.length ? 'potential_fraud' : 'correct',
    fraud_reason: findings.length ? findings.join(' ') : 'Invoice totals and required fields look consistent.',
  };
};

const uploadInvoiceAttachment = async ({ file, supplierId, requestId }) => {
  if (!file) {
    return { publicUrl: '', error: null };
  }

  try {
    const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, '-');
    const path = `supplier-invoices/${supplierId || 'unknown'}/${requestId || 'request'}-${Date.now()}-${safeName}`;
    const { error: uploadError } = await supabase.storage.from('invoices').upload(path, file, {
      cacheControl: '3600',
      upsert: false,
    });

    if (uploadError) {
      throw uploadError;
    }

    const {
      data: { publicUrl },
    } = supabase.storage.from('invoices').getPublicUrl(path);

    return { publicUrl: normalizeResourceUrl(publicUrl), error: null };
  } catch (error) {
    return { publicUrl: '', error: safeMessage(error, 'Invoice file upload failed.') };
  }
};

export const submitSupplierInvoice = async ({ requestTicket, supplierProfile, user, invoiceForm }) => {
  try {
    const requestContext = parseContext(requestTicket?.context) || requestTicket?.parsedContext || {};
    const supplierId = supplierProfile?.id || requestContext?.supplier_id || user?.id;
    const attachmentResult = await uploadInvoiceAttachment({
      file: invoiceForm.file,
      supplierId,
      requestId: requestTicket?.id,
    });

    if (attachmentResult.error) {
      throw new Error(attachmentResult.error);
    }

    const fraudAssessment = buildFraudAssessment(invoiceForm, requestContext);
    const invoiceContext = {
      request_ticket_id: requestTicket?.id,
      rfp_id: requestContext.rfp_id || null,
      supplier_id: supplierId,
      supplier_user_id: user?.id,
      supplier_name:
        supplierProfile?.company_name ||
        supplierProfile?.full_name ||
        user?.fullName ||
        user?.email ||
        'Supplier',
      request_title: requestContext.product_name || requestTicket?.query || 'Requested item',
      invoice_number: invoiceForm.invoice_number.trim(),
      po_number: invoiceForm.po_number.trim(),
      item_code: invoiceForm.item_code.trim(),
      quantity: Number(invoiceForm.quantity || 0),
      unit_price: Number(invoiceForm.unit_price || 0),
      subtotal: Number(invoiceForm.subtotal || 0),
      cgst: Number(invoiceForm.cgst || 0),
      sgst: Number(invoiceForm.sgst || 0),
      total_amount: Number(invoiceForm.total_amount || 0),
      notes: invoiceForm.notes.trim(),
      summary: invoiceForm.summary?.trim() || '',
      attachment_url: attachmentResult.publicUrl,
      status: 'submitted',
      ...fraudAssessment,
    };

    console.log('📋 Creating support_tickets entry for invoice submission...', invoiceContext.invoice_number);
    const { data: ticketData, error: ticketError } = await supabase
      .from('support_tickets')
      .insert([
        {
          user_id: user?.id,
          role: 'supplier_invoice',
          query: `Invoice ${invoiceContext.invoice_number} for ${invoiceContext.request_title}`,
          response: fraudAssessment.fraud_status === 'correct' ? 'Invoice submitted and marked consistent.' : 'Invoice submitted and flagged for admin review.',
          intent: 'supplier_invoice_submission',
          context: JSON.stringify(invoiceContext),
        },
      ])
      .select();

    if (ticketError) {
      console.error('❌ Support ticket creation failed:', ticketError);
      throw ticketError;
    }
    console.log('✅ Support ticket created:', ticketData);

    // IMPORTANT: Only use fields that exist in your Supabase invoices table
    // Fields visible in schema: id, invoice_number, po_number, item_code, quantity, amount, created_at
    const invoiceInsertPayload = {
      supplier_id: invoiceContext.supplier_id,
      supplier_name: invoiceContext.supplier_name,
      invoice_number: invoiceContext.invoice_number,
      po_number: invoiceContext.po_number,
      item_code: invoiceContext.item_code,
      quantity: invoiceContext.quantity,
      amount: invoiceContext.total_amount,
      // Do NOT include other fields unless they exist in your Supabase schema
      // If you need to store additional data, add columns to the invoices table first!
    };

    let invoiceError = null;
    try {
      console.log('💾 Attempting to insert invoice into Supabase...', invoiceInsertPayload);
      let response = await supabase.from('invoices').insert([invoiceInsertPayload]);
      if (response.error && isMissingColumnError(response.error)) {
        const fallbackPayload = {
          supplier_id: invoiceContext.supplier_id,
          invoice_number: invoiceContext.invoice_number,
          po_number: invoiceContext.po_number,
          item_code: invoiceContext.item_code,
          quantity: invoiceContext.quantity,
          amount: invoiceContext.total_amount,
        };
        console.warn('⚠️ Retrying invoice insert without optional supplier_name column.');
        response = await supabase.from('invoices').insert([fallbackPayload]);
      }
      invoiceError = response.error || null;
      if (invoiceError) {
        console.error('❌ Invoice insert error:', invoiceError);
        if (!isMissingColumnError(invoiceError)) {
          throw invoiceError;
        }
        // If it's a missing column error, log it but continue
        console.warn('⚠️ Invoice table insert skipped (missing columns):', invoiceError.message);
      } else {
        console.log('✅ Invoice inserted successfully into Supabase!');
      }
    } catch (error) {
      console.error('❌ Invoice submission catch block error:', error);
      if (!isMissingColumnError(error)) {
        throw error;
      }
      invoiceError = error;
    }

    const updatedContext = {
      ...requestContext,
      status: 'invoice_submitted',
      invoice_number: invoiceContext.invoice_number,
      invoice_ticket_id: ticketData?.[0]?.id || null,
      fraud_status: invoiceContext.fraud_status,
    };

    await supabase
      .from('support_tickets')
      .update({
        response: `Supplier submitted invoice ${invoiceContext.invoice_number}.`,
        context: JSON.stringify(updatedContext),
      })
      .eq('id', requestTicket.id);

    return {
      data: {
        invoice: invoiceContext,
        invoicePersisted: !invoiceError,
      },
      error: null,
    };
  } catch (error) {
    return { data: null, error: safeMessage(error, 'Unable to submit invoice.') };
  }
};

const syncRequestTicketStatus = async (requestTicketId, status, extra = {}) => {
  if (!requestTicketId) {
    return;
  }

  const { data, error } = await supabase.from('support_tickets').select('context').eq('id', requestTicketId).maybeSingle();

  if (error) {
    throw error;
  }

  const currentContext = parseContext(data?.context) || {};
  const nextContext = {
    ...currentContext,
    status,
    ...extra,
  };

  const { error: updateError } = await supabase
    .from('support_tickets')
    .update({
      context: JSON.stringify(nextContext),
      response: `Request moved to ${status.replaceAll('_', ' ')}.`,
    })
    .eq('id', requestTicketId);

  if (updateError) {
    throw updateError;
  }
};

export const confirmSupplierInvoice = async (invoice) => {
  try {
    const nextStatus = 'awaiting_payment';

    if (invoice.ticket_id) {
      const ticketLookup = await supabase.from('support_tickets').select('context').eq('id', invoice.ticket_id).maybeSingle();
      const invoiceContext = {
        ...(parseContext(ticketLookup.data?.context) || {}),
        status: nextStatus,
      };

      const { error: ticketUpdateError } = await supabase
        .from('support_tickets')
        .update({
          response: `Admin confirmed invoice ${invoice.invoice_number} and moved it to payment.`,
          context: JSON.stringify(invoiceContext),
        })
        .eq('id', invoice.ticket_id);

      if (ticketUpdateError) {
        throw ticketUpdateError;
      }
    }

    await syncRequestTicketStatus(invoice.request_ticket_id, nextStatus, {
      invoice_number: invoice.invoice_number,
      fraud_status: invoice.fraud_status || 'correct',
    });

    try {
      const { error: invoiceUpdateError } = await supabase
        .from('invoices')
        .update({ status: nextStatus })
        .eq('invoice_number', invoice.invoice_number);

      if (invoiceUpdateError && !isMissingColumnError(invoiceUpdateError)) {
        throw invoiceUpdateError;
      }
    } catch (error) {
      if (!isMissingColumnError(error)) {
        throw error;
      }
    }

    if (invoice.supplier_user_id) {
      const { error: notificationError } = await supabase.from('support_tickets').insert([
        {
          user_id: invoice.supplier_user_id,
          role: 'admin_notification',
          query: `Order confirmed for ${invoice.invoice_number}`,
          response: `Admin verified invoice ${invoice.invoice_number}. Your order has moved to payment processing.`,
          intent: 'supplier_order_confirmed',
          context: JSON.stringify({
            invoice_number: invoice.invoice_number,
            amount: parseAmount(invoice),
            status: nextStatus,
            supplier_name: invoice.supplier_name,
            request_ticket_id: invoice.request_ticket_id || null,
          }),
        },
      ]);

      if (notificationError) {
        throw notificationError;
      }
    }

    return { error: null };
  } catch (error) {
    return { error: safeMessage(error, 'Unable to confirm the order.') };
  }
};

export const paySupplierInvoice = async ({ invoice, supplierProfile, paymentDetails }) => {
  try {
    const nextStatus = 'paid';
    const invoiceAmountDue = Number(parseAmount(invoice));
    const paidAmount = Number(paymentDetails?.paidAmount || 0);
    const expectedAccount = normalizeAccountNumber(supplierProfile?.account_number);
    const enteredAccount = normalizeAccountNumber(paymentDetails?.accountNumber);
    const expectedIfsc = normalizeIfscCode(supplierProfile?.ifsc_code);
    const enteredIfsc = normalizeIfscCode(paymentDetails?.ifscCode);

    if (!invoice) {
      throw new Error('Invoice details are missing for payment confirmation.');
    }

    if (!supplierProfile?.account_number || !supplierProfile?.ifsc_code) {
      throw new Error('Supplier bank details are incomplete. Ask the supplier to save bank name, account number, and IFSC code first.');
    }

    if (!Number.isFinite(paidAmount) || paidAmount <= 0) {
      throw new Error('Enter the paid amount before confirming payment.');
    }

    if (Math.abs(paidAmount - invoiceAmountDue) > 0.01) {
      throw new Error(`Amount mismatch: invoice is ${invoiceAmountDue} but payment entry is ${paidAmount}.`);
    }

    if (!enteredAccount || enteredAccount !== expectedAccount) {
      throw new Error('Account number mismatch: the payment account does not match the supplier bank details.');
    }

    if (!enteredIfsc || enteredIfsc !== expectedIfsc) {
      throw new Error('IFSC mismatch: the payment IFSC does not match the supplier bank details.');
    }

    if (!paymentDetails?.paymentReference?.trim()) {
      throw new Error('Enter the payment reference before confirming payment.');
    }

    const proofVerification = await verifyPaymentProof({
      paidAmount,
      accountNumber: paymentDetails?.accountNumber,
      ifscCode: paymentDetails?.ifscCode,
      paymentReference: paymentDetails?.paymentReference?.trim(),
      file: paymentDetails?.proofFile,
    });

    if (proofVerification.error) {
      throw new Error(proofVerification.error);
    }

    const paymentProofUpload = await uploadPaymentProof({
      file: paymentDetails?.proofFile,
      supplierUserId: invoice.supplier_user_id || supplierProfile?.user_id || supplierProfile?.id,
      invoiceNumber: invoice.invoice_number || invoice.po_number || 'invoice',
    });

    if (paymentProofUpload.error) {
      throw new Error(paymentProofUpload.error);
    }

    if (invoice.ticket_id) {
      const ticketLookup = await supabase.from('support_tickets').select('context').eq('id', invoice.ticket_id).maybeSingle();
      const invoiceContext = {
        ...(parseContext(ticketLookup.data?.context) || {}),
        status: nextStatus,
        payment_reference: paymentDetails.paymentReference.trim(),
        payment_proof_url: paymentProofUpload.publicUrl,
        paid_amount: paidAmount,
        beneficiary_bank_name: supplierProfile?.bank_name || '',
        beneficiary_account_number: supplierProfile?.account_number || '',
        beneficiary_ifsc_code: supplierProfile?.ifsc_code || '',
      };

      const { error: ticketUpdateError } = await supabase
        .from('support_tickets')
        .update({
          response: `Payment completed for invoice ${invoice.invoice_number}. Order confirmed.`,
          context: JSON.stringify(invoiceContext),
        })
        .eq('id', invoice.ticket_id);

      if (ticketUpdateError) {
        throw ticketUpdateError;
      }
    }

    await syncRequestTicketStatus(invoice.request_ticket_id, nextStatus, {
      invoice_number: invoice.invoice_number,
      fraud_status: invoice.fraud_status || 'correct',
      payment_reference: paymentDetails.paymentReference.trim(),
      payment_proof_url: paymentProofUpload.publicUrl,
      paid_amount: paidAmount,
    });

    try {
      const { error: invoiceUpdateError } = await supabase
        .from('invoices')
        .update({ status: nextStatus, amount_due: 0 })
        .eq('invoice_number', invoice.invoice_number);

      if (invoiceUpdateError && !isMissingColumnError(invoiceUpdateError)) {
        throw invoiceUpdateError;
      }
    } catch (error) {
      if (!isMissingColumnError(error)) {
        throw error;
      }
    }

    if (invoice.supplier_user_id) {
      const { error: notificationError } = await supabase.from('support_tickets').insert([
        {
          user_id: invoice.supplier_user_id,
          role: 'admin_notification',
          query: `Payment confirmed for ${invoice.invoice_number}`,
          response: `Admin confirmed the order and marked payment complete for ${invoice.invoice_number}.`,
          intent: 'supplier_payment_confirmed',
          context: JSON.stringify({
            invoice_number: invoice.invoice_number,
            amount: paidAmount,
            status: nextStatus,
            supplier_name: invoice.supplier_name,
            payment_reference: paymentDetails.paymentReference.trim(),
            payment_proof_url: paymentProofUpload.publicUrl,
            bank_name: supplierProfile?.bank_name || '',
            account_number: supplierProfile?.account_number || '',
            ifsc_code: supplierProfile?.ifsc_code || '',
            confirmation_message: 'Payment has been verified against the supplier bank details. Order is confirmed.',
          }),
        },
      ]);

      if (notificationError) {
        throw notificationError;
      }
    }

    return { error: null };
  } catch (error) {
    return { error: safeMessage(error, 'Unable to complete payment.') };
  }
};

export const saveSupplierAdminReview = async ({ adminUser, supplierId, supplierName, invoice, rating, reviewText }) => {
  try {
    const normalizedRating = Number(rating);
    if (!supplierId) {
      throw new Error('Supplier details are missing for this review.');
    }

    const payloadContext = {
      supplier_id: supplierId,
      supplier_name: supplierName || 'Supplier',
      invoice_number: invoice?.invoice_number || invoice?.po_number || '',
      po_number: invoice?.po_number || '',
      item_code: invoice?.item_code || '',
      rating: normalizedRating,
      review_text: reviewText?.trim() || '',
      status: 'delivery_verified',
    };

    const { error: supportTicketError } = await supabase.from('support_tickets').insert([
      {
        user_id: adminUser?.id || supplierId,
        role: 'admin_review',
        query: `Admin review for ${supplierName || supplierId}`,
        response: normalizedRating
          ? `Admin rated this supplier ${normalizedRating}/5 after successful delivery verification.`
          : 'Admin saved delivery verification without a rating.',
        intent: 'supplier_admin_review',
        context: JSON.stringify(payloadContext),
      },
    ]);

    if (supportTicketError) {
      throw supportTicketError;
    }

    return { error: null };
  } catch (error) {
    return { error: safeMessage(error, 'Unable to save the supplier review.') };
  }
};
