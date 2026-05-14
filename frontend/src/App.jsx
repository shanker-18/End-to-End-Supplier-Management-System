import { useEffect, useMemo, useState } from "react";
import Chatbot from "./components/Chatbot";
import DeliveryUpload from "./components/DeliveryUpload";
import Loader from "./components/Loader";
import { getSession, hydrateSession, onSessionChange, signIn, signOut, signUp } from "./lib/auth";
import {
  confirmSupplierInvoice,
  createRfp,
  generateSupplierInvoiceDraft,
  getAdminOverview,
  getAllRfps,
  getSupplierNotifications,
  getSupplierProfile,
  getSupplierRecommendations,
  getSupplierRequests,
  getSupplierSubmittedInvoices,
  paySupplierInvoice,
  saveSupplierProfile,
  saveSupplierAdminReview,
  sendRfpToSupplier,
  submitSupplierInvoice,
} from "./lib/database";

const menuItems = [
  { key: "dashboard", label: "Dashboard" },
  { key: "rfp", label: "RFP (Create Request)" },
  { key: "recommendedSuppliers", label: "Recommended Suppliers" },
  { key: "supplierManagement", label: "Supplier Management" },
  { key: "invoices", label: "Invoices" },
  { key: "deliveryCheck", label: "Delivery Check" },
  { key: "payments", label: "Payments" },
  { key: "support", label: "Issues/Support" },
];

const defaultCategoryOptions = ["General", "Electrical", "Laptop", "Mobiles", "Cement", "Steel"];
const OTHER_CATEGORY_OPTION = "Others";

const initialFormState = {
  fullName: "",
  email: "",
  password: "",
  role: "supplier",
};

const emptyOverview = {
  stats: [
    { title: "Total Suppliers", value: "0" },
    { title: "Active Orders", value: "0" },
    { title: "Pending Invoices", value: "0" },
    { title: "Payments Due", value: 0 },
  ],
  rfps: [],
  suppliers: [],
  invoices: [],
  supportCases: [],
  warnings: [],
};

const getDisplayName = (user) => user?.fullName || user?.email || "User";

const formatCurrency = (value) => {
  const amount = Number(value);
  if (!Number.isFinite(amount)) {
    return "$0";
  }

  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: amount % 1 === 0 ? 0 : 2,
  }).format(amount);
};

const formatDate = (value) => {
  if (!value) {
    return "-";
  }

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return "-";
  }

  return date.toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
};

const formatId = (value) => {
  if (!value) {
    return "-";
  }

  const stringValue = String(value);
  return stringValue.length > 8 ? stringValue.slice(0, 8).toUpperCase() : stringValue.toUpperCase();
};

const normalizeStatus = (value) => String(value || "open").replaceAll("_", " ");

const isAdminApprovedInvoice = (invoice) => {
  const status = String(invoice?.status || "").trim().toLowerCase();
  return status === "awaiting_payment" || status === "paid";
};

const invoiceAmount = (invoice) => {
  const fields = ["amount_due", "due_amount", "balance_due", "total_amount", "grand_total", "total", "amount"];
  for (const field of fields) {
    const amount = Number(invoice?.[field]);
    if (Number.isFinite(amount)) {
      return amount;
    }
  }

  return 0;
};

const supplierName = (supplier, index) =>
  supplier?.company_name ||
  supplier?.supplier_name ||
  supplier?.name ||
  supplier?.full_name ||
  supplier?.email ||
  `Supplier ${index + 1}`;

const supplierCategory = (supplier) =>
  supplier?.category || supplier?.specialization || supplier?.industry || supplier?.service_type || "General";

const supplierStatus = (supplier) =>
  supplier?.status || supplier?.approval_status || supplier?.verification_status || "active";

const isSupplierVerified = (supplier) => String(supplier?.verification_status || "").toLowerCase() === "verified";
const normalizeAccountNumber = (value) => String(value || "").replace(/\s+/g, "");
const normalizeIfscCode = (value) => String(value || "").replace(/\s+/g, "").toUpperCase();

const findSupplierProfileForInvoice = (invoice, suppliers = []) => {
  const invoiceSupplierUserId = String(invoice?.supplier_user_id || "");
  const invoiceSupplierId = String(invoice?.supplier_id || "");

  return (
    suppliers.find((supplier) => String(supplier?.user_id || "") === invoiceSupplierUserId) ||
    suppliers.find((supplier) => String(supplier?.id || "") === invoiceSupplierId) ||
    null
  );
};

const initialSupplierProfile = {
  full_name: "",
  company_name: "",
  email: "",
  phone: "",
  category: "General",
  specialization: "",
  address: "",
  gst_number: "",
  pan_number: "",
  aadhaar_number: "",
  govt_id_type: "pan",
  govt_id_name: "",
  govt_id_number: "",
  govt_proof_file: null,
  govt_proof_url: "",
  bank_name: "",
  account_number: "",
  ifsc_code: "",
  payment_terms: "",
};

const createInvoiceDraft = (request) => {
  const context = request?.parsedContext || {};

  return {
    invoice_number: "",
    po_number: "",
    item_code: context.product_name || "",
    quantity: context.quantity || "",
    unit_price: "",
    subtotal: "",
    cgst: "",
    sgst: "",
    total_amount: "",
    notes: "",
    file: null,
    summary: "",
  };
};

const invoiceFraudTone = (invoice) => {
  const value = String(invoice?.fraud_status || "").toLowerCase();
  if (value === "correct") {
    return "success";
  }

  if (value.includes("fraud") || value.includes("review")) {
    return "error";
  }

  return "";
};

const supplierRequestProgress = (request) => {
  const status = String(request?.status || "").toLowerCase();
  if (status === "invoice_submitted") {
    return "Submitted";
  }

  if (status === "invoice_drafted") {
    return "Draft Ready";
  }

  return "Awaiting Invoice";
};

const buildAdminRequestDetails = (request, context) => {
  if (!request) {
    return [];
  }

  return [
    { label: "Request ID", value: context.rfp_id ? `REQ-${formatId(context.rfp_id)}` : formatId(request.id) },
    { label: "Product / Deal", value: context.product_name || request.query || "-" },
    { label: "Category", value: context.category || "General" },
    { label: "Requested Quantity", value: context.quantity || 0 },
    { label: "Current Status", value: normalizeStatus(context.status || "open") },
    { label: "Description", value: context.description || "No additional description was shared." },
    { label: "Admin Message", value: request.query || "No direct admin message found." },
    { label: "System Note", value: request.response || "No extra note available." },
    { label: "Sent On", value: formatDate(request.created_at) },
  ].filter((item) => item.value !== "" && item.value !== null && item.value !== undefined);
};

function App() {
  const [authView, setAuthView] = useState("signin");
  const [session, setSession] = useState(() => getSession());

  useEffect(() => {
    let mounted = true;

    hydrateSession().then((user) => {
      if (mounted) {
        setSession(user);
      }
    });

    const {
      data: { subscription },
    } = onSessionChange((user) => {
      if (mounted) {
        setSession(user);
      }
    });

    return () => {
      mounted = false;
      subscription.unsubscribe();
    };
  }, []);

  const handleSignIn = async ({ email, password, role }) => {
    const result = await signIn(email, password, role);
    if (!result.error) {
      setSession(result.user);
    }
    return result;
  };

  const handleSignUp = async ({ fullName, email, password, role }) => {
    const result = await signUp(email, password, {
      full_name: fullName,
      role,
    });

    if (!result.error) {
      setSession(result.user);
    }
    return result;
  };

  const handleLogout = () => {
    signOut();
    setSession(null);
    setAuthView("signin");
  };

  if (!session) {
    return <AuthScreen view={authView} onViewChange={setAuthView} onSignIn={handleSignIn} onSignUp={handleSignUp} />;
  }

  if (session.role === "admin") {
    return <AdminDashboard user={session} onLogout={handleLogout} />;
  }

  return <SupplierDashboard user={session} onLogout={handleLogout} />;
}

function AuthScreen({ view, onViewChange, onSignIn, onSignUp }) {
  const [form, setForm] = useState(initialFormState);
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState("");

  const isRegister = view === "register";

  const updateField = (field) => (event) => {
    setForm((current) => ({ ...current, [field]: event.target.value }));
  };

  const submit = async (event) => {
    event.preventDefault();

    if (isRegister && (!form.fullName || !form.email || !form.password)) {
      setMessage("Fill in all fields.");
      return;
    }

    if (!isRegister && (!form.email || !form.password)) {
      setMessage("Fill in all fields.");
      return;
    }

    setLoading(true);
    setMessage("");

    const result = isRegister ? await onSignUp(form) : await onSignIn(form);

    if (result.error) {
      setMessage(result.error);
    } else {
      setMessage(isRegister ? "Account created. Redirecting to your dashboard." : "Login successful. Welcome back.");
    }

    setLoading(false);
  };

  return (
    <main className="auth-shell">
      <section className="auth-hero">
        <p className="eyebrow">End-to-End Supplier Management</p>
        <h1>Premium operations console for procurement, suppliers, and support.</h1>
        <p className="hero-copy">
          Create requests, manage supplier operations, and keep delivery support in one clean workspace.
        </p>

        <div className="feature-row">
          <div className="feature-card">
            <span>01</span>
            <strong>RFP workflow</strong>
            <p>Capture request details and keep a searchable request log.</p>
          </div>
          <div className="feature-card">
            <span>02</span>
            <strong>Delivery support</strong>
            <p>Validate delivery notes and ask the support bot for context.</p>
          </div>
          <div className="feature-card">
            <span>03</span>
            <strong>Role-based entry</strong>
            <p>Switch between admin and supplier experiences instantly.</p>
          </div>
        </div>
      </section>

      <section className="auth-card">
          <div className="auth-card-logo">
            <img src="/VCT Logo White (Orange Vetra).png" alt="Vcreteck" className="brand-logo auth-logo" />
          </div>
        <div className="tab-switch">
          <button type="button" className={view === "signin" ? "active" : ""} onClick={() => onViewChange("signin")}>
            Sign In
          </button>
          <button type="button" className={view === "register" ? "active" : ""} onClick={() => onViewChange("register")}>
            Register
          </button>
        </div>

        <div className="auth-heading">
          <p className="panel-kicker">Secure Access</p>
          <h2>{isRegister ? "Create your account" : "Sign in to continue"}</h2>
        </div>

        <form className="auth-form" onSubmit={submit}>
          {isRegister ? (
            <label>
              <span>Full Name</span>
              <input type="text" value={form.fullName} onChange={updateField("fullName")} placeholder="John Doe" disabled={loading} />
            </label>
          ) : null}

          <label>
            <span>I am</span>
            <select value={form.role} onChange={updateField("role")} disabled={loading}>
              <option value="admin">Admin</option>
              <option value="supplier">Supplier</option>
            </select>
          </label>

          <label>
            <span>Email</span>
            <input type="email" value={form.email} onChange={updateField("email")} placeholder="name@company.com" disabled={loading} />
          </label>

          <label>
            <span>Password</span>
            <input type="password" value={form.password} onChange={updateField("password")} placeholder="........" disabled={loading} />
          </label>

          {message ? (
            <div className={`feedback ${message.includes("successful") || message.includes("created") ? "success" : "error"}`}>
              {message}
            </div>
          ) : null}

          <button type="submit" className="primary-action" disabled={loading}>
            {loading ? (isRegister ? "Creating account..." : "Signing in...") : isRegister ? "Create Account" : "Sign In"}
          </button>

          <button type="button" className="text-action" onClick={() => onViewChange(isRegister ? "signin" : "register")}>
            {isRegister ? "Back to Sign In" : "New user? Register here"}
          </button>
        </form>
      </section>
    </main>
  );
}

function AdminDashboard({ user, onLogout }) {
  const [activeSection, setActiveSection] = useState("dashboard");
  const [overview, setOverview] = useState(emptyOverview);
  const [loadingOverview, setLoadingOverview] = useState(true);
  const [bannerMessage, setBannerMessage] = useState("");

  const loadOverview = async () => {
    setLoadingOverview(true);
    const { data, error } = await getAdminOverview();

    if (data) {
      setOverview(data);
      setBannerMessage(data.warnings.length ? data.warnings.join(" ") : "");
    }

    if (error) {
      setBannerMessage(error);
    }

    setLoadingOverview(false);
  };

  useEffect(() => {
    loadOverview();
  }, []);

  const renderSection = () => {
    switch (activeSection) {
      case "dashboard":
        return <DashboardStats overview={overview} loading={loadingOverview} />;
      case "rfp":
        return <RfpPage onBack={() => setActiveSection("dashboard")} onSaved={loadOverview} />;
      case "recommendedSuppliers":
        return <RecommendedSuppliersSection suppliers={overview.suppliers} rfps={overview.rfps} />;
      case "supplierManagement":
        return <SupplierManagementSection suppliers={overview.suppliers} />;
      case "invoices":
        return <InvoicesSection invoices={overview.invoices} onRefresh={loadOverview} />;
      case "deliveryCheck":
        return <DeliveryCheckSection invoices={overview.invoices} adminUser={user} onRefresh={loadOverview} />;
      case "payments":
        return <PaymentsSection invoices={overview.invoices} suppliers={overview.suppliers} onRefresh={loadOverview} />;
      case "support":
        return <SupportSection />;
      default:
        return <DashboardStats overview={overview} loading={loadingOverview} />;
    }
  };

  return (
    <div className="dashboard-shell">
      <aside className="sidebar">
        <div className="sidebar-brand">
          <div className="brand-header">
            <img src="/VCT Logo White (Orange Vetra).png" alt="Vcreteck" className="brand-logo" />
          </div>
          <p className="eyebrow">Admin Panel</p>
          <h2>Supplier Platform</h2>
          <p>Welcome, {getDisplayName(user)}.</p>
        </div>

        <nav className="sidebar-nav">
          {menuItems.map((item) => (
            <button
              key={item.key}
              type="button"
              onClick={() => setActiveSection(item.key)}
              className={activeSection === item.key ? "nav-item active" : "nav-item"}
            >
              {item.label}
            </button>
          ))}
        </nav>

        <button type="button" className="ghost-action sidebar-logout" onClick={onLogout}>
          Logout
        </button>
      </aside>

      <main className="dashboard-main">
        <div className="dashboard-hero">
          <div>
            <p className="panel-kicker">Operations Overview</p>
            <h1>Admin Dashboard</h1>
            <p>Manage requests, suppliers, invoices, delivery checks, payments, and support from one Supabase-backed workspace.</p>
          </div>
          <div className="hero-chip">Delivery Check is now separate from the chatbot</div>
        </div>

        {bannerMessage ? <div className="feedback error">{bannerMessage}</div> : null}

        {renderSection()}
      </main>
    </div>
  );
}

function DashboardStats({ overview, loading }) {
  const stats = overview.stats.map((item) => ({
    ...item,
    value: item.title === "Payments Due" ? formatCurrency(item.value) : item.value,
  }));

  return (
    <>
      <section className="stats-grid">
        {stats.map((item) => (
          <article key={item.title} className="stat-card">
            <p>{item.title}</p>
            <strong>{loading ? "..." : item.value}</strong>
          </article>
        ))}
      </section>

      <section className="dashboard-panels">
        <article className="surface-card">
          <p className="panel-kicker">Live RFP Queue</p>
          <h2>Recent requests from Supabase</h2>
          <ul className="insight-list">
            {overview.rfps.slice(0, 4).map((request) => (
              <li key={request.id}>
                {request.product_name || request.title || "Untitled request"} in {request.category || "General"} for {request.quantity || 0} units
              </li>
            ))}
            {!overview.rfps.length ? <li>No RFP records found yet.</li> : null}
          </ul>
        </article>

        <article className="surface-card accent-card">
          <p className="panel-kicker">Support Status</p>
          <h2>Admin actions available</h2>
          <p>
            Use RFP to save procurement requests in Supabase, then open Issues/Support to review recent cases and chat with the support bot.
          </p>
        </article>
      </section>
    </>
  );
}

function RecommendedSuppliersSection({ suppliers, rfps }) {
  const [selectedRfpId, setSelectedRfpId] = useState("");
  const [recommendations, setRecommendations] = useState([]);
  const [loadingRecommendations, setLoadingRecommendations] = useState(false);
  const [message, setMessage] = useState("");
  const [sendingSupplierId, setSendingSupplierId] = useState("");
  const [sentSupplierIds, setSentSupplierIds] = useState([]);

  useEffect(() => {
    if (!selectedRfpId && rfps.length) {
      setSelectedRfpId(String(rfps[0].id));
    }
  }, [rfps, selectedRfpId]);

  const selectedRfp = rfps.find((rfp) => String(rfp.id) === selectedRfpId) || null;

  const suppliersById = useMemo(
    () => Object.fromEntries((suppliers || []).map((supplier) => [String(supplier.id), supplier])),
    [suppliers]
  );

  const handleRecommend = async (event) => {
    event.preventDefault();

    if (!selectedRfp) {
      setMessage("Select an RFP request first.");
      return;
    }

    setLoadingRecommendations(true);
    setMessage("");

    const { data, error } = await getSupplierRecommendations({
      product_name: selectedRfp.product_name || selectedRfp.title || "General request",
      quantity: Number(selectedRfp.quantity || 1),
      category: selectedRfp.category || "General",
      requirements: selectedRfp.description || "",
      top_k: 3,
    });

    if (error) {
      setMessage(error);
      setRecommendations([]);
      setLoadingRecommendations(false);
      return;
    }

    setRecommendations(data);
    setSentSupplierIds([]);
    setMessage(data.length ? "Top 3 recommended suppliers are ready." : "No matching suppliers were recommended.");
    setLoadingRecommendations(false);
  };

  const handleSendRequest = async (recommendation) => {
    if (!selectedRfp) {
      setMessage("Select an RFP request first.");
      return;
    }

    const supplier = suppliersById[String(recommendation.supplier_id)];
    if (!supplier) {
      setMessage("Supplier details could not be found.");
      return;
    }

    setSendingSupplierId(String(recommendation.supplier_id));
    const { error } = await sendRfpToSupplier({ rfp: selectedRfp, supplier });

    if (error) {
      setMessage(error);
      setSendingSupplierId("");
      return;
    }

    setSentSupplierIds((current) => [...new Set([...current, String(recommendation.supplier_id)])]);
    setMessage(`Request ${`REQ-${formatId(selectedRfp.id)}`} sent to ${recommendation.supplier_name}.`);
    setSendingSupplierId("");
  };

  return (
    <section className="surface-card rfp-shell">
      <div className="section-header">
        <div>
          <p className="panel-kicker">Admin Panel</p>
          <h2>Recommended Suppliers</h2>
          <p>Select a submitted RFP request, then get the top 3 supplier recommendations for that request.</p>
        </div>
      </div>

      <form className="rfp-form recommendation-form" onSubmit={handleRecommend}>
        <label>
          <span>Select Submitted RFP</span>
          <select value={selectedRfpId} onChange={(event) => setSelectedRfpId(event.target.value)} disabled={loadingRecommendations || !rfps.length}>
            {!rfps.length ? <option value="">No submitted RFPs found</option> : null}
            {rfps.map((rfp) => (
              <option key={rfp.id} value={rfp.id}>
                {`REQ-${formatId(rfp.id)} | ${rfp.product_name || rfp.title || "Untitled"} | Qty ${rfp.quantity || 0}`}
              </option>
            ))}
          </select>
        </label>

        <label>
          <span>Product</span>
          <input type="text" value={selectedRfp?.product_name || selectedRfp?.title || ""} disabled />
        </label>

        <label>
          <span>Category</span>
          <input type="text" value={selectedRfp?.category || ""} disabled />
        </label>

        <label>
          <span>Requirements</span>
          <input
            type="text"
            value={selectedRfp?.description || ""}
            placeholder="Saved RFP description"
            disabled
          />
        </label>

        <label>
          <span>Quantity</span>
          <input type="text" value={selectedRfp?.quantity || ""} disabled />
        </label>

        <div className="form-actions">
          <button type="submit" className="primary-action" disabled={loadingRecommendations || !selectedRfp}>
            {loadingRecommendations ? "Finding best suppliers..." : "Get Top 3 Suppliers"}
          </button>
          {message ? <p className={`inline-feedback ${message.includes("ready") ? "success" : "error"}`}>{message}</p> : null}
        </div>
      </form>

      <div className="info-grid">
        {recommendations.length ? (
          recommendations.slice(0, 3).map((supplier, index) => (
            <article key={supplier.supplier_id || `${supplier.supplier_name}-${index}`} className="surface-card info-card">
              <p className="panel-kicker">{supplier.category || "General"}</p>
              <h2>{supplier.supplier_name}</h2>
              <p>Status: {normalizeStatus(supplier.status)}</p>
              <p>Contact: {supplier.contact || "Not available"}</p>
              <p>Score: {supplier.score}/100</p>
              <p>Why: {supplier.reason}</p>
              <button
                type="button"
                className="primary-action send-request-btn"
                disabled={
                  sendingSupplierId === String(supplier.supplier_id) ||
                  sentSupplierIds.includes(String(supplier.supplier_id)) ||
                  !suppliersById[String(supplier.supplier_id)]?.user_id
                }
                onClick={() => handleSendRequest(supplier)}
              >
                {sendingSupplierId === String(supplier.supplier_id)
                  ? "Sending..."
                  : sentSupplierIds.includes(String(supplier.supplier_id))
                    ? "Request Sent"
                    : !suppliersById[String(supplier.supplier_id)]?.user_id
                      ? "Login Not Linked"
                    : "Send Request"}
              </button>
              {!suppliersById[String(supplier.supplier_id)]?.user_id ? (
                <p className="card-note">This supplier does not have a linked login account yet.</p>
              ) : null}
            </article>
          ))
        ) : suppliers.length ? (
          suppliers.slice(0, 3).map((supplier, index) => (
            <article key={supplier.id || `${supplierName(supplier, index)}-${index}`} className="surface-card info-card">
              <p className="panel-kicker">{supplierCategory(supplier)}</p>
              <h2>{supplierName(supplier, index)}</h2>
              <p>Status: {normalizeStatus(supplierStatus(supplier))}</p>
              <p>Contact: {supplier.email || supplier.phone || "Not available"}</p>
            </article>
          ))
        ) : (
          <div className="empty-state-card">No supplier records found in Supabase yet.</div>
        )}
      </div>
    </section>
  );
}

function SupplierManagementSection({ suppliers }) {
  return (
    <section className="table-shell">
      <div className="table-header">
        <h3>Supplier Management</h3>
        <p>Review supplier records and first-time onboarding details saved in the `suppliers` table.</p>
      </div>

      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Supplier</th>
              <th>Category</th>
              <th>Contact</th>
              <th>Status</th>
              <th>Phone</th>
            </tr>
          </thead>
          <tbody>
            {suppliers.length ? (
              suppliers.map((supplier, index) => (
                <tr key={supplier.id || `${supplierName(supplier, index)}-${index}`}>
                  <td>{supplierName(supplier, index)}</td>
                  <td>{supplierCategory(supplier)}</td>
                  <td>{supplier.email || supplier.phone || "-"}</td>
                  <td>
                    <span className="status-pill">{normalizeStatus(supplierStatus(supplier))}</span>
                  </td>
                  <td>{supplier.phone || "-"}</td>
                </tr>
              ))
            ) : (
              <tr>
                <td colSpan={5} className="empty-table">
                  No suppliers found yet.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function InvoicesSection({ invoices, onRefresh }) {
  const [selectedInvoiceId, setSelectedInvoiceId] = useState("");
  const [actionMessage, setActionMessage] = useState("");
  const [confirmingInvoiceId, setConfirmingInvoiceId] = useState("");

  useEffect(() => {
    if (!selectedInvoiceId && invoices.length) {
      setSelectedInvoiceId(String(invoices[0].id || invoices[0].ticket_id || invoices[0].invoice_number));
    }
  }, [invoices, selectedInvoiceId]);

  const selectedInvoice =
    invoices.find(
      (invoice) => String(invoice.id || invoice.ticket_id || invoice.invoice_number) === selectedInvoiceId
    ) || invoices[0] || null;

  const canConfirm =
    selectedInvoice &&
    String(selectedInvoice.status || "").toLowerCase() !== "awaiting_payment" &&
    String(selectedInvoice.status || "").toLowerCase() !== "paid" &&
    String(selectedInvoice.fraud_status || "").toLowerCase() === "correct";

  const handleConfirmOrder = async () => {
    if (!selectedInvoice) {
      return;
    }

    setConfirmingInvoiceId(String(selectedInvoice.id || selectedInvoice.ticket_id || selectedInvoice.invoice_number));
    setActionMessage("");
    const { error } = await confirmSupplierInvoice(selectedInvoice);

    if (error) {
      setActionMessage(error);
    } else {
      setActionMessage("Order confirmed. This invoice is now waiting in the payment queue.");
      if (onRefresh) {
        await onRefresh();
      }
    }

    setConfirmingInvoiceId("");
  };

  return (
    <section className="surface-card rfp-shell">
      <div className="section-header">
        <div>
          <p className="panel-kicker">Admin Panel</p>
          <h2>Invoices</h2>
          <p>Open any supplier invoice, review its details, and confirm the order before moving to payment.</p>
        </div>
      </div>

      {!invoices.length ? (
        <div className="empty-state-card">No invoices found yet.</div>
      ) : (
        <div className="admin-invoice-layout">
          <div className="admin-invoice-list">
            {invoices.map((invoice, index) => {
              const key = String(invoice.id || invoice.ticket_id || invoice.invoice_number || `invoice-${index}`);
              return (
                <button
                  key={key}
                  type="button"
                  className={selectedInvoiceId === key ? "admin-invoice-chip active" : "admin-invoice-chip"}
                  onClick={() => setSelectedInvoiceId(key)}
                >
                  <span>{invoice.supplier_name || invoice.supplier_id || "-"}</span>
                  <strong>{invoice.invoice_number || invoice.po_number || formatId(invoice.id)}</strong>
                  <small>{formatCurrency(invoiceAmount(invoice))}</small>
                </button>
              );
            })}
          </div>

          {selectedInvoice ? (
            <div className="admin-invoice-detail">
              <div className="supplier-card-head">
                <div>
                  <p className="panel-kicker">Invoice Review</p>
                  <h3>{selectedInvoice.invoice_number || selectedInvoice.po_number || "-"}</h3>
                </div>
                <div className="admin-invoice-statuses">
                  <span className="status-pill">{normalizeStatus(selectedInvoice.status)}</span>
                  <span className={`status-pill ${invoiceFraudTone(selectedInvoice)}`}>
                    {selectedInvoice.fraud_status ? normalizeStatus(selectedInvoice.fraud_status) : "review pending"}
                  </span>
                </div>
              </div>

              <div className="supplier-detail-grid supplier-detail-grid--expanded">
                <div>
                  <span>Supplier</span>
                  <strong>{selectedInvoice.supplier_name || selectedInvoice.supplier_id || "-"}</strong>
                </div>
                <div>
                  <span>PO Number</span>
                  <strong>{selectedInvoice.po_number || "-"}</strong>
                </div>
                <div>
                  <span>Item Code</span>
                  <strong>{selectedInvoice.item_code || "-"}</strong>
                </div>
                <div>
                  <span>Quantity</span>
                  <strong>{selectedInvoice.quantity || 0}</strong>
                </div>
                <div>
                  <span>Subtotal</span>
                  <strong>{formatCurrency(selectedInvoice.subtotal || invoiceAmount(selectedInvoice))}</strong>
                </div>
                <div>
                  <span>Total</span>
                  <strong>{formatCurrency(invoiceAmount(selectedInvoice))}</strong>
                </div>
              </div>

              <div className="invoice-preview-summary">
                <span>Supplier Summary</span>
                <p>{selectedInvoice.summary || selectedInvoice.notes || selectedInvoice.request_title || "No extra summary was provided."}</p>
              </div>

              {selectedInvoice.fraud_reason && String(selectedInvoice.fraud_status || "").toLowerCase() !== "correct" ? (
                <div className="feedback error">Issue: {selectedInvoice.fraud_reason}</div>
              ) : null}

              {selectedInvoice.attachment_url ? (
                <a className="ghost-action" href={selectedInvoice.attachment_url} target="_blank" rel="noreferrer">
                  View Uploaded Invoice File
                </a>
              ) : null}

              {actionMessage ? (
                <div className={`feedback ${actionMessage.includes("confirmed") ? "success" : "error"}`}>{actionMessage}</div>
              ) : null}

              <div className="supplier-builder-actions">
                <button
                  type="button"
                  className="primary-action"
                  disabled={!canConfirm || confirmingInvoiceId === String(selectedInvoice.id || selectedInvoice.ticket_id || selectedInvoice.invoice_number)}
                  onClick={handleConfirmOrder}
                >
                  {confirmingInvoiceId === String(selectedInvoice.id || selectedInvoice.ticket_id || selectedInvoice.invoice_number)
                    ? "Confirming..."
                    : "Confirm Order"}
                </button>
                {!canConfirm ? (
                  <p className="inline-feedback error">Only correct invoices that are not already in payment can be confirmed.</p>
                ) : null}
              </div>
            </div>
          ) : null}
        </div>
      )}
    </section>
  );
}

function PaymentsSection({ invoices, suppliers, onRefresh }) {
  const [paymentMessage, setPaymentMessage] = useState("");
  const [payingInvoiceId, setPayingInvoiceId] = useState("");
  const [selectedInvoiceId, setSelectedInvoiceId] = useState("");
  const [paymentForm, setPaymentForm] = useState({
    paidAmount: "",
    accountNumber: "",
    ifscCode: "",
    paymentReference: "",
    proofFile: null,
  });
  const dueInvoices = invoices.filter((invoice) => String(invoice.status || "").toLowerCase() === "awaiting_payment");
  const totalDue = dueInvoices.reduce((sum, invoice) => sum + invoiceAmount(invoice), 0);
  const selectedInvoice =
    dueInvoices.find((invoice) => String(invoice.id || invoice.ticket_id || invoice.invoice_number) === selectedInvoiceId) ||
    dueInvoices[0] ||
    null;
  const selectedSupplierProfile = selectedInvoice ? findSupplierProfileForInvoice(selectedInvoice, suppliers) : null;

  useEffect(() => {
    if (!selectedInvoiceId && dueInvoices.length) {
      setSelectedInvoiceId(String(dueInvoices[0].id || dueInvoices[0].ticket_id || dueInvoices[0].invoice_number));
    }
  }, [dueInvoices, selectedInvoiceId]);

  useEffect(() => {
    if (!selectedInvoice) {
      return;
    }

    setPaymentForm({
      paidAmount: String(invoiceAmount(selectedInvoice) || ""),
      accountNumber: selectedSupplierProfile?.account_number || "",
      ifscCode: selectedSupplierProfile?.ifsc_code || "",
      paymentReference: "",
      proofFile: null,
    });
  }, [selectedInvoiceId, selectedInvoice?.invoice_number, selectedSupplierProfile?.account_number, selectedSupplierProfile?.ifsc_code]);

  const updatePaymentForm = (field) => (event) => {
    const value = field === "proofFile" ? event.target.files?.[0] || null : event.target.value;
    setPaymentForm((current) => ({ ...current, [field]: value }));
  };

  const handlePay = async () => {
    if (!selectedInvoice) {
      setPaymentMessage("Select an invoice from the payment queue first.");
      return;
    }

    if (!selectedSupplierProfile) {
      setPaymentMessage("Supplier bank details are missing. Ask the supplier to save the bank details first.");
      return;
    }

    setPayingInvoiceId(String(selectedInvoice.id || selectedInvoice.ticket_id || selectedInvoice.invoice_number));
    setPaymentMessage("");
    const { error } = await paySupplierInvoice({
      invoice: selectedInvoice,
      supplierProfile: selectedSupplierProfile,
      paymentDetails: paymentForm,
    });

    if (error) {
      setPaymentMessage(error);
    } else {
      setPaymentMessage(`Payment completed for ${selectedInvoice.invoice_number}. Amount, account, and IFSC matched. Supplier notified with proof.`);
      if (onRefresh) {
        await onRefresh();
      }
    }

    setPayingInvoiceId("");
  };

  return (
    <section className="surface-card rfp-shell">
      <div className="section-header">
        <div>
          <p className="panel-kicker">Finance Overview</p>
          <h2>Payments</h2>
          <p>Only confirmed invoices appear here. Verify the supplier bank details, paid amount, and payment proof before marking payment complete.</p>
        </div>
      </div>

      {paymentMessage ? <div className={`feedback ${paymentMessage.includes("completed") ? "success" : "error"}`}>{paymentMessage}</div> : null}

      <section className="stats-grid compact-grid">
        <article className="stat-card">
          <p>Invoices Awaiting Payment</p>
          <strong>{dueInvoices.length}</strong>
        </article>
        <article className="stat-card">
          <p>Total Due</p>
          <strong>{formatCurrency(totalDue)}</strong>
        </article>
      </section>

      <div className="table-shell">
        <div className="table-header">
          <h3>Pending Payment Queue</h3>
          <p>Pick an invoice, review the supplier bank details, then upload the payment proof.</p>
        </div>

        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Invoice</th>
                <th>Supplier</th>
                <th>Due Amount</th>
                <th>Status</th>
                <th>Bank Status</th>
              </tr>
            </thead>
            <tbody>
              {dueInvoices.length ? (
                dueInvoices.map((invoice, index) => (
                  <tr
                    key={invoice.id || `payment-${index}`}
                    onClick={() => setSelectedInvoiceId(String(invoice.id || invoice.ticket_id || invoice.invoice_number))}
                    style={{ cursor: "pointer" }}
                  >
                    <td>{invoice.invoice_number || invoice.po_number || formatId(invoice.id)}</td>
                    <td>{invoice.supplier_name || invoice.supplier_id || "-"}</td>
                    <td>{formatCurrency(invoiceAmount(invoice))}</td>
                    <td>
                      <span className="status-pill">{normalizeStatus(invoice.status)}</span>
                    </td>
                    <td>{findSupplierProfileForInvoice(invoice, suppliers)?.account_number ? "Ready" : "Missing bank details"}</td>
                  </tr>
                ))
              ) : (
                <tr>
                  <td colSpan={5} className="empty-table">
                    No pending payments found.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {selectedInvoice ? (
        <div className="dashboard-panels">
          <article className="surface-card">
            <p className="panel-kicker">Supplier Bank Details</p>
            <h2>{selectedInvoice.supplier_name || selectedInvoice.supplier_id || "Supplier payment details"}</h2>
            <div className="supplier-detail-grid">
              <div>
                <span>Invoice</span>
                <strong>{selectedInvoice.invoice_number || selectedInvoice.po_number || "-"}</strong>
              </div>
              <div>
                <span>Amount Due</span>
                <strong>{formatCurrency(invoiceAmount(selectedInvoice))}</strong>
              </div>
              <div>
                <span>Bank Name</span>
                <strong>{selectedSupplierProfile?.bank_name || "-"}</strong>
              </div>
              <div>
                <span>Account Number</span>
                <strong>{selectedSupplierProfile?.account_number || "-"}</strong>
              </div>
              <div>
                <span>IFSC Code</span>
                <strong>{selectedSupplierProfile?.ifsc_code || "-"}</strong>
              </div>
              <div>
                <span>Payment Terms</span>
                <strong>{selectedSupplierProfile?.payment_terms || "-"}</strong>
              </div>
            </div>
            {!selectedSupplierProfile?.account_number || !selectedSupplierProfile?.ifsc_code ? (
              <div className="feedback error">Supplier bank details are incomplete. Ask the supplier to complete the bank details section before payment.</div>
            ) : null}
          </article>

          <article className="surface-card">
            <p className="panel-kicker">Payment Confirmation</p>
            <h2>Verify amount and upload proof</h2>
            <div className="supplier-profile-form">
              <label>
                <span>Paid Amount</span>
                <input type="number" value={paymentForm.paidAmount} onChange={updatePaymentForm("paidAmount")} />
              </label>
              <label>
                <span>Beneficiary Account Number</span>
                <input type="text" value={paymentForm.accountNumber} onChange={updatePaymentForm("accountNumber")} />
              </label>
              <label>
                <span>Beneficiary IFSC Code</span>
                <input type="text" value={paymentForm.ifscCode} onChange={updatePaymentForm("ifscCode")} />
              </label>
              <label>
                <span>Payment Reference</span>
                <input type="text" value={paymentForm.paymentReference} onChange={updatePaymentForm("paymentReference")} placeholder="UTR / transaction reference" />
              </label>
              <label className="supplier-profile-form__wide">
                <span>Upload Payment Proof</span>
                <input type="file" onChange={updatePaymentForm("proofFile")} />
              </label>
            </div>

            <div className="supplier-builder-actions">
              <button
                type="button"
                className="primary-action admin-pay-button"
                disabled={payingInvoiceId === String(selectedInvoice.id || selectedInvoice.ticket_id || selectedInvoice.invoice_number)}
                onClick={handlePay}
              >
                {payingInvoiceId === String(selectedInvoice.id || selectedInvoice.ticket_id || selectedInvoice.invoice_number) ? "Confirming..." : "Confirm Payment"}
              </button>
              {selectedSupplierProfile?.account_number && normalizeAccountNumber(paymentForm.accountNumber) !== normalizeAccountNumber(selectedSupplierProfile.account_number) ? (
                <p className="inline-feedback error">Entered account number does not match the supplier bank details.</p>
              ) : null}
              {selectedSupplierProfile?.ifsc_code && normalizeIfscCode(paymentForm.ifscCode) !== normalizeIfscCode(selectedSupplierProfile.ifsc_code) ? (
                <p className="inline-feedback error">Entered IFSC code does not match the supplier bank details.</p>
              ) : null}
            </div>
          </article>
        </div>
      ) : null}
    </section>
  );
}

function SupportSection() {
  return (
    <section className="support-shell">
      <div className="support-grid">
        <Chatbot />
      </div>
    </section>
  );
}

function DeliveryCheckSection({ invoices, adminUser, onRefresh }) {
  const approvedInvoices = invoices.filter(isAdminApprovedInvoice);

  return (
    <section className="support-shell">
      <div className="section-header">
        <div>
          <p className="panel-kicker">Admin Panel</p>
          <h2>Delivery Check</h2>
          <p>Select an invoice already approved by admin, upload the delivery note, and review any mismatch immediately.</p>
        </div>
      </div>

      <DeliveryUpload approvedInvoices={approvedInvoices} adminUser={adminUser} onReviewSaved={onRefresh} />
    </section>
  );
}

function SupplierDashboard({ user, onLogout }) {
  const [assignedRequests, setAssignedRequests] = useState([]);
  const [loadingRequests, setLoadingRequests] = useState(true);
  const [requestMessage, setRequestMessage] = useState("");
  const [notifications, setNotifications] = useState([]);
  const [profile, setProfile] = useState(initialSupplierProfile);
  const [profileRecord, setProfileRecord] = useState(null);
  const [loadingProfile, setLoadingProfile] = useState(true);
  const [savingProfile, setSavingProfile] = useState(false);
  const [profileMessage, setProfileMessage] = useState("");
  const [invoiceForms, setInvoiceForms] = useState({});
  const [invoiceMessage, setInvoiceMessage] = useState("");
  const [submittingRequestId, setSubmittingRequestId] = useState("");
  const [generatingRequestId, setGeneratingRequestId] = useState("");
  const [activeRequestId, setActiveRequestId] = useState("");

  useEffect(() => {
    const loadSupplierWorkspace = async () => {
      setLoadingProfile(true);
      setLoadingRequests(true);

      const [
        { data: supplierData, error: supplierError },
        { data: requestData, error: requestError },
        { data: submittedInvoices, error: submittedInvoicesError },
        { data: notificationData },
      ] = await Promise.all([
        getSupplierProfile(user.id),
        getSupplierRequests(user.id),
        getSupplierSubmittedInvoices(user.id),
        getSupplierNotifications(user.id),
      ]);

      if (supplierError) {
        setProfileMessage(supplierError);
      } else if (supplierData) {
        setProfileRecord(supplierData);
        setProfile({
          full_name: supplierData.full_name || "",
          company_name: supplierData.company_name || "",
          email: supplierData.email || user.email || "",
          phone: supplierData.phone || "",
          category: supplierData.category || "General",
          specialization: supplierData.specialization || "",
          address: supplierData.address || "",
          gst_number: supplierData.gst_number || "",
          pan_number: supplierData.pan_number || "",
          aadhaar_number: supplierData.aadhaar_number || "",
          govt_id_type: supplierData.govt_id_type || "pan",
          govt_id_name: supplierData.govt_id_name || "",
          govt_id_number: supplierData.govt_id_number || "",
          govt_proof_file: null,
          govt_proof_url: supplierData.govt_proof_url || "",
          bank_name: supplierData.bank_name || "",
          account_number: supplierData.account_number || "",
          ifsc_code: supplierData.ifsc_code || "",
          payment_terms: supplierData.payment_terms || "",
        });
      } else {
        setProfile((current) => ({
          ...current,
          full_name: user.fullName || "",
          email: user.email || "",
        }));
      }

      if (requestError) {
        setRequestMessage(requestError);
        setAssignedRequests([]);
      } else {
        const requests = requestData || [];
        const submittedByRequestId = Object.fromEntries(
          (submittedInvoices || [])
            .filter((item) => item.parsedContext?.request_ticket_id)
            .map((item) => [String(item.parsedContext.request_ticket_id), item.parsedContext])
        );

        const hydratedRequests = requests.map((request) => {
          const submittedInvoice = submittedByRequestId[String(request.id)];

          if (!submittedInvoice) {
            return request;
          }

          return {
            ...request,
            parsedContext: {
              ...(request.parsedContext || {}),
              status: "invoice_submitted",
              invoice_number: submittedInvoice.invoice_number || "",
              fraud_status: submittedInvoice.fraud_status || "",
            },
          };
        });

        setAssignedRequests(hydratedRequests);
        setActiveRequestId((current) => current || String(requests[0]?.id || ""));
        setInvoiceForms(
          hydratedRequests.reduce((accumulator, request) => {
            const submittedInvoice = submittedByRequestId[String(request.id)];
            accumulator[request.id] = submittedInvoice
              ? {
                  ...createInvoiceDraft(request),
                  ...submittedInvoice,
                  file: null,
                }
              : createInvoiceDraft(request);
            return accumulator;
          }, {})
        );
        setRequestMessage(submittedInvoicesError || "");
      }

      setNotifications(notificationData || []);

      setLoadingProfile(false);
      setLoadingRequests(false);
    };

    loadSupplierWorkspace();
  }, [user.id]);

  const updateProfileField = (field) => (event) => {
    setProfile((current) => ({ ...current, [field]: event.target.value }));
  };

  const updateProfileFile = (event) => {
    const nextFile = event.target.files?.[0] || null;
    setProfile((current) => ({ ...current, govt_proof_file: nextFile }));
  };

  const handleSaveProfile = async (event) => {
    event.preventDefault();

    if (!profile.full_name || !profile.company_name || !profile.email || !profile.phone || !profile.address) {
      setProfileMessage("Fill in full name, company name, email, phone, and address before saving.");
      return;
    }

    if (!profile.govt_id_type || !profile.govt_id_name || !profile.govt_id_number || (!profile.govt_proof_file && !profile.govt_proof_url)) {
      setProfileMessage("Upload Aadhaar or PAN proof once and enter the exact government ID details before saving.");
      return;
    }

    if (!profile.bank_name || !profile.account_number || !profile.ifsc_code) {
      setProfileMessage("Enter bank name, account number, and IFSC code in the bank details section before saving.");
      return;
    }

    setSavingProfile(true);
    setProfileMessage("");

    const { data, error } = await saveSupplierProfile({
      ...profile,
      user_id: user.id,
    });

    if (error) {
      setProfileMessage(error);
    } else {
      setProfileRecord(data);
      setProfile((current) => ({
        ...current,
        govt_proof_file: null,
        govt_proof_url: data?.govt_proof_url || current.govt_proof_url,
      }));
      setProfileMessage(
        isSupplierVerified(data)
          ? "Supplier verified successfully. The uploaded government proof matched the submitted details."
          : data?.verification_message
            ? `${data.verification_message} Please reupload the correct Aadhaar or PAN proof.`
            : "Government ID details did not match the submitted supplier details. Please reupload the correct Aadhaar or PAN proof."
      );
    }

    setSavingProfile(false);
  };

  const updateInvoiceField = (requestId, field, value) => {
    setInvoiceForms((current) => {
      const next = {
        ...current,
        [requestId]: {
          ...(current[requestId] || createInvoiceDraft(assignedRequests.find((item) => item.id === requestId))),
          [field]: value,
        },
      };

      const draft = next[requestId];
      const quantity = Number(draft.quantity || 0);
      const unitPrice = Number(draft.unit_price || 0);
      const subtotal = quantity * unitPrice;
      const cgst = Number(draft.cgst || 0);
      const sgst = Number(draft.sgst || 0);

      if (field === "quantity" || field === "unit_price") {
        draft.subtotal = subtotal ? String(subtotal) : "";
        draft.total_amount = subtotal || cgst || sgst ? String(subtotal + cgst + sgst) : "";
      }

      if (field === "cgst" || field === "sgst" || field === "subtotal") {
        draft.total_amount = Number(draft.subtotal || 0) || cgst || sgst ? String(Number(draft.subtotal || 0) + cgst + sgst) : "";
      }

      return next;
    });
  };

  const handleGenerateInvoice = async (request) => {
    if (!profile.full_name || !profile.company_name || !profile.email || !profile.phone || !profile.address) {
      setInvoiceMessage("Save the supplier profile first, including address and contact details, before generating an invoice.");
      return;
    }

    if (!isSupplierVerified(profileRecord)) {
      setInvoiceMessage("Complete Aadhaar or PAN verification successfully before generating an invoice.");
      return;
    }

    const form = invoiceForms[request.id] || createInvoiceDraft(request);
    if (!form.quantity || !form.unit_price) {
      setInvoiceMessage("Enter quantity and unit price so Gemini can generate the invoice draft.");
      return;
    }

    setGeneratingRequestId(String(request.id));
    setInvoiceMessage("");

    const requestContext = request.parsedContext || {};
    const { data, error, warning } = await generateSupplierInvoiceDraft({
      supplier_name: profile.full_name,
      company_name: profile.company_name,
      supplier_email: profile.email,
      supplier_phone: profile.phone,
      supplier_address: profile.address,
      supplier_gst: profile.gst_number,
      supplier_pan: profile.pan_number,
      bank_name: "",
      account_number: "",
      ifsc_code: "",
      payment_terms: "",
      request_title: requestContext.product_name || request.query || "Requested item",
      request_description: requestContext.description || "",
      request_category: requestContext.category || profile.category || "General",
      requested_quantity: Number(form.quantity || requestContext.quantity || 1),
      po_number: form.po_number || "",
      item_code: form.item_code || requestContext.product_name || "",
      unit_price: Number(form.unit_price || 0),
      cgst: Number(form.cgst || 0),
      sgst: Number(form.sgst || 0),
      notes: form.notes || "",
    });

    if (error) {
      setInvoiceMessage(error);
      setGeneratingRequestId("");
      return;
    }

    setInvoiceForms((current) => ({
      ...current,
      [request.id]: {
        ...(current[request.id] || {}),
        ...data,
        file: current[request.id]?.file || null,
      },
    }));
    setAssignedRequests((current) =>
      current.map((item) =>
        item.id === request.id
          ? {
              ...item,
              parsedContext: {
                ...(item.parsedContext || {}),
                status: "invoice_drafted",
              },
            }
          : item
      )
    );
    setInvoiceMessage(
      warning ||
        "Gemini generated an invoice draft. Review the preview and then send it to admin if everything looks right."
    );
    setGeneratingRequestId("");
  };

  const handleSubmitInvoice = async (request) => {
    if (!profileRecord?.id) {
      setInvoiceMessage("Save supplier profile first so the admin request can be tied to your supplier record.");
      return;
    }

    if (!isSupplierVerified(profileRecord)) {
      setInvoiceMessage("Only verified suppliers can submit invoices. Reupload the correct Aadhaar or PAN proof first.");
      return;
    }

    const form = invoiceForms[request.id] || createInvoiceDraft(request);
    if (!form.invoice_number || !form.po_number || !form.item_code || !form.quantity || !form.unit_price) {
      setInvoiceMessage("Fill in invoice number, PO number, item code, quantity, and unit price before submitting.");
      return;
    }

    setSubmittingRequestId(String(request.id));
    setInvoiceMessage("");

    const { data, error } = await submitSupplierInvoice({
      requestTicket: request,
      supplierProfile: profileRecord,
      user,
      invoiceForm: form,
    });

    if (error) {
      setInvoiceMessage(error);
      setSubmittingRequestId("");
      return;
    }

    setAssignedRequests((current) =>
      current.map((item) =>
        item.id === request.id
          ? {
              ...item,
              parsedContext: {
                ...(item.parsedContext || {}),
                status: "invoice_submitted",
                invoice_number: data?.invoice?.invoice_number || "",
                fraud_status: data?.invoice?.fraud_status || "",
              },
            }
          : item
      )
    );
    setInvoiceMessage(
      data?.invoicePersisted
        ? "Invoice submitted successfully and pushed into the admin invoice queue."
        : "Invoice submitted for admin review. It is visible to admin even though the direct invoice-table save was skipped."
    );
    setSubmittingRequestId("");
  };

  const activeRequest = assignedRequests.find((item) => String(item.id) === activeRequestId) || assignedRequests[0] || null;
  const activeContext = activeRequest?.parsedContext || {};
  const activeDraft = activeRequest ? invoiceForms[activeRequest.id] || createInvoiceDraft(activeRequest) : null;
  const draftReady = Boolean(activeDraft?.invoice_number && activeDraft?.total_amount);
  const activeSubmitted = String(activeContext.status || "").toLowerCase() === "invoice_submitted";
  const activeRequestDetails = buildAdminRequestDetails(activeRequest, activeContext);

  return (
    <div className="supplier-shell supplier-shell--premium">
      <header className="supplier-command">
        <div className="supplier-command__intro">
          <div className="brand-header supplier-brand-header">
            <img src="/VCT Logo White (Orange Vetra).png" alt="Vcreteck" className="brand-logo supplier-brand-logo" />
          </div>
          <p className="panel-kicker">Supplier Workspace</p>
          <h1>Supplier invoice desk.</h1>
          <div className="supplier-command__highlights">
            <span>{isSupplierVerified(profileRecord) ? "Verified onboarding" : "Verification pending"}</span>
            <span>{assignedRequests.length ? "Live request queue" : "Waiting for requests"}</span>
            <span>{draftReady ? "Draft preview ready" : "Input workspace active"}</span>
          </div>
        </div>

        <div className="supplier-command__rail">
          <div className="supplier-metric-card">
            <span>Profile</span>
            <strong>{profileRecord ? (isSupplierVerified(profileRecord) ? "Verified" : "Recheck") : "Pending"}</strong>
            <small>{profileRecord ? "Government proof and business details" : "Complete onboarding to unlock requests"}</small>
          </div>
          <div className="supplier-metric-card">
            <span>Requests</span>
            <strong>{assignedRequests.length}</strong>
            <small>{assignedRequests.length ? "Admin briefs waiting for response" : "No new assignments yet"}</small>
          </div>
          <div className="supplier-metric-card">
            <span>Draft Mode</span>
            <strong>{draftReady ? "Preview" : "Input"}</strong>
            <small>{draftReady ? "Invoice is ready for review" : "Complete pricing to generate draft"}</small>
          </div>
          <button type="button" className="ghost-action supplier-logout" onClick={onLogout}>
            Logout
          </button>
        </div>
      </header>

      <section className="supplier-studio-grid">
        <article className="surface-card supplier-profile-card">
          <div className="supplier-card-head">
            <div>
              <p className="panel-kicker">Profile Vault</p>
              <h2>{profileRecord ? "Supplier profile synced" : "Complete your supplier identity"}</h2>
            </div>
            <span className="status-pill">
              {profileRecord ? (isSupplierVerified(profileRecord) ? "verified" : normalizeStatus(profileRecord.verification_status || "pending")) : "required"}
            </span>
          </div>

          <p className="supplier-card-copy">
            Upload either Aadhaar or PAN proof. The supplier is marked verified only when the government ID details match the submitted supplier details.
          </p>

          {loadingProfile ? <Loader /> : null}

          <form className="supplier-profile-form" onSubmit={handleSaveProfile}>
            <label>
              <span>Full Name</span>
              <input type="text" value={profile.full_name} onChange={updateProfileField("full_name")} disabled={savingProfile || loadingProfile} placeholder="Supplier contact name" />
            </label>
            <label>
              <span>Company Name</span>
              <input type="text" value={profile.company_name} onChange={updateProfileField("company_name")} disabled={savingProfile || loadingProfile} placeholder="Business legal name" />
            </label>
            <label>
              <span>Email</span>
              <input type="email" value={profile.email} onChange={updateProfileField("email")} disabled={savingProfile || loadingProfile} placeholder="name@company.com" />
            </label>
            <label>
              <span>Phone</span>
              <input type="text" value={profile.phone} onChange={updateProfileField("phone")} disabled={savingProfile || loadingProfile} placeholder="+91 98xxxxxxx" />
            </label>
            <label className="supplier-profile-form__wide">
              <span>Business Address</span>
              <textarea value={profile.address} onChange={updateProfileField("address")} disabled={savingProfile || loadingProfile} placeholder="Full business address" rows={3} />
            </label>
            <label>
              <span>Category</span>
              <input type="text" value={profile.category} onChange={updateProfileField("category")} disabled={savingProfile || loadingProfile} placeholder="Electrical, steel, cement..." />
            </label>
            <label>
              <span>Specialization</span>
              <input type="text" value={profile.specialization} onChange={updateProfileField("specialization")} disabled={savingProfile || loadingProfile} placeholder="Bulk supply, OEM, fast delivery..." />
            </label>
            <label>
              <span>GST Number</span>
              <input type="text" value={profile.gst_number} onChange={updateProfileField("gst_number")} disabled={savingProfile || loadingProfile} placeholder="GSTIN" />
            </label>
            <label>
              <span>PAN Number</span>
              <input type="text" value={profile.pan_number} onChange={updateProfileField("pan_number")} disabled={savingProfile || loadingProfile} placeholder="PAN" />
            </label>
            <label>
              <span>Aadhaar Number</span>
              <input type="text" value={profile.aadhaar_number} onChange={updateProfileField("aadhaar_number")} disabled={savingProfile || loadingProfile} placeholder="Aadhaar number" />
            </label>
            <label>
              <span>Government Proof Type</span>
              <select value={profile.govt_id_type} onChange={updateProfileField("govt_id_type")} disabled={savingProfile || loadingProfile}>
                <option value="pan">PAN</option>
                <option value="aadhaar">Aadhaar</option>
              </select>
            </label>
            <label>
              <span>Name On Government ID</span>
              <input
                type="text"
                value={profile.govt_id_name}
                onChange={updateProfileField("govt_id_name")}
                disabled={savingProfile || loadingProfile}
                placeholder="Enter exactly as printed on the proof"
              />
            </label>
            <label>
              <span>{profile.govt_id_type === "aadhaar" ? "Aadhaar Number On Proof" : "PAN Number On Proof"}</span>
              <input
                type="text"
                value={profile.govt_id_number}
                onChange={updateProfileField("govt_id_number")}
                disabled={savingProfile || loadingProfile}
                placeholder={profile.govt_id_type === "aadhaar" ? "Enter Aadhaar number from proof" : "Enter PAN number from proof"}
              />
            </label>
            <label className="supplier-profile-form__wide">
              <span>Upload Aadhaar Or PAN Proof</span>
              <input
                type="file"
                accept=".pdf,.png,.jpg,.jpeg"
                onChange={updateProfileFile}
                disabled={savingProfile || loadingProfile}
              />
            </label>
            {profile.govt_proof_url ? (
              <div className={`feedback ${isSupplierVerified(profileRecord) ? "success" : "error"}`}>
                Government proof uploaded. Current proof is on file and the latest verification result is{" "}
                {normalizeStatus(profileRecord?.verification_status || "pending")}.
                {profileRecord?.verification_message ? ` ${profileRecord.verification_message}` : ""}
              </div>
            ) : null}

            <div className="supplier-card-head supplier-profile-form__wide">
              <div>
                <p className="panel-kicker">Bank Details</p>
                <h3>Payment destination for admin payouts</h3>
              </div>
            </div>
            <label>
              <span>Bank Name</span>
              <input type="text" value={profile.bank_name} onChange={updateProfileField("bank_name")} disabled={savingProfile || loadingProfile} placeholder="Bank of India" />
            </label>
            <label>
              <span>Account Number</span>
              <input type="text" value={profile.account_number} onChange={updateProfileField("account_number")} disabled={savingProfile || loadingProfile} placeholder="Account number for payment" />
            </label>
            <label>
              <span>IFSC Code</span>
              <input type="text" value={profile.ifsc_code} onChange={updateProfileField("ifsc_code")} disabled={savingProfile || loadingProfile} placeholder="IFSC code" />
            </label>
            <label className="supplier-profile-form__wide">
              <span>Payment Terms</span>
              <textarea value={profile.payment_terms} onChange={updateProfileField("payment_terms")} disabled={savingProfile || loadingProfile} rows={2} placeholder="Example: 30% advance, balance after delivery" />
            </label>

            {profileMessage ? (
              <div className={`feedback ${profileMessage.includes("verified successfully") ? "success" : "error"}`}>{profileMessage}</div>
            ) : null}

            <button type="submit" className="primary-action" disabled={savingProfile || loadingProfile}>
              {savingProfile ? "Saving..." : profileRecord ? "Save And Recheck Verification" : "Save And Verify Supplier"}
            </button>
          </form>
        </article>

        <article className="surface-card supplier-request-board">
          <div className="supplier-card-head">
            <div>
              <p className="panel-kicker">Request Queue</p>
              <h2>Admin requests waiting for invoice drafts</h2>
            </div>
            <span className="status-pill">{assignedRequests.length} active</span>
          </div>

          {requestMessage ? <div className="feedback error">{requestMessage}</div> : null}

          <div className="supplier-request-board__list">
            {!loadingRequests && !assignedRequests.length ? (
              <div className="empty-state-card">No requests have been sent to your supplier account yet.</div>
            ) : null}

            {assignedRequests.map((item) => {
              const request = item.parsedContext || {};
              const active = String(item.id) === String(activeRequest?.id || "");
              return (
                <button
                  key={item.id}
                  type="button"
                  className={active ? "supplier-request-chip active" : "supplier-request-chip"}
                  onClick={() => setActiveRequestId(String(item.id))}
                >
                  <span>{request.category || "General"}</span>
                  <strong>{request.product_name || item.query}</strong>
                  <p>{request.description || item.query || "Open to view full admin details."}</p>
                  <div className="supplier-request-chip__meta">
                    <small>Qty {request.quantity || 0}</small>
                    <small>{supplierRequestProgress(request)}</small>
                  </div>
                </button>
              );
            })}
          </div>
        </article>
      </section>

      <section className="supplier-workbench">
        <article className="surface-card supplier-request-detail">
          <div className="supplier-card-head">
            <div>
              <p className="panel-kicker">Request Brief</p>
              <h2>{activeRequest ? activeContext.product_name || activeRequest.query : "Select a request"}</h2>
            </div>
            {activeRequest ? <span className="status-pill">{supplierRequestProgress(activeContext)}</span> : null}
          </div>

          {!activeRequest ? (
            <div className="empty-state-card">Choose a request to start the invoice drafting flow.</div>
          ) : (
            <>
              <div className="supplier-deal-banner">
                <div>
                  <span>Deal from Admin</span>
                  <strong>{activeContext.product_name || activeRequest.query}</strong>
                </div>
                <div>
                  <span>Quantity</span>
                  <strong>{activeContext.quantity || 0}</strong>
                </div>
                <div>
                  <span>Status</span>
                  <strong>{supplierRequestProgress(activeContext)}</strong>
                </div>
              </div>

              <div className="supplier-detail-grid supplier-detail-grid--expanded">
                {activeRequestDetails.map((item) => (
                  <div key={item.label}>
                    <span>{item.label}</span>
                    <strong>{item.value}</strong>
                  </div>
                ))}
              </div>

              {invoiceMessage ? (
                <div className={`feedback ${invoiceMessage.includes("submitted") || invoiceMessage.includes("generated") || invoiceMessage.includes("visible") ? "success" : "error"}`}>
                  {invoiceMessage}
                </div>
              ) : null}

              <div className="supplier-invoice-builder">
                <div className="supplier-invoice-form">
                  <div className="supplier-card-head">
                    <div>
                      <p className="panel-kicker">Invoice Input</p>
                      <h3>Feed Gemini the right commercial details</h3>
                    </div>
                  </div>

                  <div className="supplier-form-grid">
                    <label>
                      <span>PO Number</span>
                      <input type="text" value={activeDraft?.po_number || ""} onChange={(event) => updateInvoiceField(activeRequest.id, "po_number", event.target.value)} disabled={activeSubmitted} />
                    </label>
                    <label>
                      <span>Item Code</span>
                      <input type="text" value={activeDraft?.item_code || ""} onChange={(event) => updateInvoiceField(activeRequest.id, "item_code", event.target.value)} disabled={activeSubmitted} />
                    </label>
                    <label>
                      <span>Quantity</span>
                      <input type="number" value={activeDraft?.quantity || ""} onChange={(event) => updateInvoiceField(activeRequest.id, "quantity", event.target.value)} disabled={activeSubmitted} />
                    </label>
                    <label>
                      <span>Unit Price</span>
                      <input type="number" value={activeDraft?.unit_price || ""} onChange={(event) => updateInvoiceField(activeRequest.id, "unit_price", event.target.value)} disabled={activeSubmitted} />
                    </label>
                    <label>
                      <span>CGST</span>
                      <input type="number" value={activeDraft?.cgst || ""} onChange={(event) => updateInvoiceField(activeRequest.id, "cgst", event.target.value)} disabled={activeSubmitted} />
                    </label>
                    <label>
                      <span>SGST</span>
                      <input type="number" value={activeDraft?.sgst || ""} onChange={(event) => updateInvoiceField(activeRequest.id, "sgst", event.target.value)} disabled={activeSubmitted} />
                    </label>
                    <label className="supplier-form-grid__wide">
                      <span>Commercial Notes</span>
                      <textarea rows={3} value={activeDraft?.notes || ""} onChange={(event) => updateInvoiceField(activeRequest.id, "notes", event.target.value)} disabled={activeSubmitted} placeholder="Delivery timeline, payment milestones, packaging notes..." />
                    </label>
                    <label className="supplier-form-grid__wide">
                      <span>Attach Invoice File</span>
                      <input type="file" accept=".pdf,.png,.jpg,.jpeg,.doc,.docx" onChange={(event) => updateInvoiceField(activeRequest.id, "file", event.target.files?.[0] || null)} disabled={activeSubmitted} />
                    </label>
                  </div>

                  <div className="supplier-builder-actions">
                    <button
                      type="button"
                      className="primary-action"
                      disabled={activeSubmitted || generatingRequestId === String(activeRequest.id)}
                      onClick={() => handleGenerateInvoice(activeRequest)}
                    >
                      {activeSubmitted ? "Already Submitted" : generatingRequestId === String(activeRequest.id) ? "Generating..." : "Generate With Gemini"}
                    </button>

                    <button
                      type="button"
                      className="ghost-action"
                      disabled={!draftReady || activeSubmitted || submittingRequestId === String(activeRequest.id)}
                      onClick={() => handleSubmitInvoice(activeRequest)}
                    >
                      {activeSubmitted ? "Sent To Admin" : submittingRequestId === String(activeRequest.id) ? "Sending..." : "Use This Invoice And Send"}
                    </button>
                  </div>
                </div>

                <div className="supplier-invoice-preview">
                  <div className="supplier-card-head">
                    <div>
                      <p className="panel-kicker">Gemini Preview</p>
                      <h3>Supplier-approved invoice draft</h3>
                    </div>
                    {activeContext.fraud_status ? (
                      <span className={`status-pill ${activeContext.fraud_status === "correct" ? "success" : "error"}`}>
                        {normalizeStatus(activeContext.fraud_status)}
                      </span>
                    ) : null}
                  </div>

                  {!draftReady ? (
                    <div className="empty-state-card">
                      Enter pricing details and generate an invoice draft. Gemini will prepare the invoice structure here for review.
                    </div>
                  ) : (
                    <div className="invoice-preview-sheet">
                      <div className="invoice-preview-head">
                        <div>
                          <span>Invoice Number</span>
                          <strong>{activeDraft.invoice_number}</strong>
                        </div>
                        <div>
                          <span>PO Number</span>
                          <strong>{activeDraft.po_number || "-"}</strong>
                        </div>
                      </div>

                      <div className="invoice-preview-parties">
                        <div>
                          <span>Supplier</span>
                          <strong>{profile.company_name || profile.full_name || "-"}</strong>
                          <p>{profile.address || "-"}</p>
                        </div>
                      <div>
                        <span>Request</span>
                        <strong>{activeContext.product_name || "-"}</strong>
                        <p>{activeContext.description || activeRequest.query || "No extra request description."}</p>
                      </div>
                    </div>

                      <div className="invoice-preview-table">
                        <div>
                          <span>Item Code</span>
                          <strong>{activeDraft.item_code}</strong>
                        </div>
                        <div>
                          <span>Quantity</span>
                          <strong>{activeDraft.quantity}</strong>
                        </div>
                        <div>
                          <span>Unit Price</span>
                          <strong>{formatCurrency(activeDraft.unit_price)}</strong>
                        </div>
                        <div>
                          <span>Subtotal</span>
                          <strong>{formatCurrency(activeDraft.subtotal)}</strong>
                        </div>
                        <div>
                          <span>CGST</span>
                          <strong>{formatCurrency(activeDraft.cgst)}</strong>
                        </div>
                        <div>
                          <span>SGST</span>
                          <strong>{formatCurrency(activeDraft.sgst)}</strong>
                        </div>
                        <div className="invoice-preview-total">
                          <span>Total</span>
                          <strong>{formatCurrency(activeDraft.total_amount)}</strong>
                        </div>
                      </div>

                      <div className="invoice-preview-summary">
                        <span>AI Summary</span>
                        <p>{activeDraft.summary || activeDraft.notes || "Invoice ready for review."}</p>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </>
          )}
        </article>
      </section>

      <section className="support-shell support-shell-compact">
        {notifications.length ? (
          <div className="surface-card supplier-notification-panel">
            <div className="supplier-card-head">
              <div>
                <p className="panel-kicker">Notifications</p>
                <h2>Updates from admin</h2>
              </div>
            </div>

            <div className="support-case-list">
              {notifications.map((note) => (
                <article key={note.id} className="support-case-item">
                  <strong>{note.query}</strong>
                  <span>{formatDate(note.created_at)}</span>
                  <p>{note.response}</p>
                  {note.parsedContext?.payment_reference ? <p>Reference: {note.parsedContext.payment_reference}</p> : null}
                  {note.parsedContext?.amount ? <p>Amount: {formatCurrency(note.parsedContext.amount)}</p> : null}
                  {note.parsedContext?.account_number ? <p>Account Paid: {note.parsedContext.account_number}</p> : null}
                  {note.parsedContext?.ifsc_code ? <p>IFSC: {note.parsedContext.ifsc_code}</p> : null}
                  {note.parsedContext?.confirmation_message ? <p>{note.parsedContext.confirmation_message}</p> : null}
                  {note.parsedContext?.payment_proof_url ? (
                    <a href={note.parsedContext.payment_proof_url} target="_blank" rel="noreferrer">
                      View Payment Proof
                    </a>
                  ) : null}
                </article>
              ))}
            </div>
          </div>
        ) : null}

        <div className="support-grid support-grid-single">
          <Chatbot />
        </div>
      </section>
    </div>
  );
}

function RfpPage({ onBack, onSaved }) {
  const [requests, setRequests] = useState([]);
  const [productName, setProductName] = useState("");
  const [quantity, setQuantity] = useState("");
  const [category, setCategory] = useState("General");
  const [customCategory, setCustomCategory] = useState("");
  const [description, setDescription] = useState("");
  const [message, setMessage] = useState("");
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(true);

  const loadRfps = async () => {
    setRefreshing(true);
    const { data, error } = await getAllRfps();

    if (error) {
      setMessage(error);
      setRefreshing(false);
      return;
    }

    setRequests(data || []);
    setRefreshing(false);
  };

  useEffect(() => {
    loadRfps();
  }, []);

  const categoryOptions = useMemo(() => {
    const currentCategories = requests
      .map((item) => item.category)
      .filter((value) => value && value !== OTHER_CATEGORY_OPTION);
    return Array.from(new Set([...defaultCategoryOptions, ...currentCategories, OTHER_CATEGORY_OPTION]));
  }, [requests]);

  const handleSaveRfp = async (event) => {
    event.preventDefault();

    const finalCategory = category === OTHER_CATEGORY_OPTION ? customCategory.trim() : category;

    if (!productName || !quantity || !finalCategory) {
      setMessage("Fill in all required fields.");
      return;
    }

    setLoading(true);
    setMessage("");

    const { data, error } = await createRfp({
      title: productName,
      product_name: productName,
      quantity: Number(quantity),
      category: finalCategory,
      description,
      status: "open",
    });

    if (error) {
      setMessage(error);
      setLoading(false);
      return;
    }

    const savedRequest = data?.[0];
    if (savedRequest) {
      setRequests((prev) => [savedRequest, ...prev]);
      setMessage("RFP saved to Supabase successfully.");
      setProductName("");
      setQuantity("");
      setCategory("General");
      setCustomCategory("");
      setDescription("");
      if (onSaved) {
        onSaved();
      }
    }

    setLoading(false);
  };

  return (
    <section className="surface-card rfp-shell">
      <div className="section-header">
        <div>
          <p className="panel-kicker">Admin Panel</p>
          <h2>Create RFP</h2>
          <p>Load existing RFPs from Supabase and save every new request back to the `rfps` table.</p>
        </div>
        <div className="section-actions">
          <button type="button" className="ghost-action" onClick={loadRfps}>
            Refresh
          </button>
          <button type="button" className="ghost-action" onClick={onBack}>
            Back
          </button>
        </div>
      </div>

      <form onSubmit={handleSaveRfp} className="rfp-form">
        <label>
          <span>Product Name</span>
          <input type="text" value={productName} onChange={(event) => setProductName(event.target.value)} placeholder="Laptop" required disabled={loading} />
        </label>

        <label>
          <span>Category</span>
          <select value={category} onChange={(event) => setCategory(event.target.value)} disabled={loading}>
            {categoryOptions.map((option) => (
              <option key={option} value={option}>
                {option}
              </option>
            ))}
          </select>
        </label>

        {category === OTHER_CATEGORY_OPTION ? (
          <label>
            <span>Enter Category</span>
            <input
              type="text"
              value={customCategory}
              onChange={(event) => setCustomCategory(event.target.value)}
              placeholder="Enter custom category"
              required
              disabled={loading}
            />
          </label>
        ) : null}

        <label>
          <span>Quantity</span>
          <input type="number" value={quantity} onChange={(event) => setQuantity(event.target.value)} placeholder="123" min="1" required disabled={loading} />
        </label>

        <label>
          <span>Description</span>
          <input
            type="text"
            value={description}
            onChange={(event) => setDescription(event.target.value)}
            placeholder="I need a laptop in the Lenovo brand"
            disabled={loading}
          />
        </label>

        <div className="form-actions">
          <button type="submit" className="primary-action" disabled={loading}>
            {loading ? "Saving..." : "Save RFP"}
          </button>
          {message ? <p className={`inline-feedback ${message.includes("successfully") ? "success" : "error"}`}>{message}</p> : null}
        </div>
      </form>

      <div className="table-shell">
        <div className="table-header">
          <h3>Saved RFP Requests</h3>
          <p>{refreshing ? "Loading from Supabase..." : "Most recent requests appear first."}</p>
        </div>

        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Request ID</th>
                <th>Product</th>
                <th>Category</th>
                <th>Quantity</th>
                <th>Status</th>
                <th>Created</th>
                <th>Description</th>
              </tr>
            </thead>
            <tbody>
              {requests.length === 0 ? (
                <tr>
                  <td colSpan={7} className="empty-table">
                    No requests yet.
                  </td>
                </tr>
              ) : (
                requests.map((request) => (
                  <tr key={request.id}>
                    <td>REQ-{formatId(request.id)}</td>
                    <td>{request.product_name || request.title || "-"}</td>
                    <td>{request.category || "General"}</td>
                    <td>{request.quantity || 0}</td>
                    <td>
                      <span className="status-pill">{normalizeStatus(request.status)}</span>
                    </td>
                    <td>{formatDate(request.created_at)}</td>
                    <td>{request.description || "-"}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  );
}

export default App;
