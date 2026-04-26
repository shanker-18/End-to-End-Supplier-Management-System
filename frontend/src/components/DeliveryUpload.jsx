import { useState } from "react";
import { saveSupplierAdminReview } from "../lib/database";

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL || "http://localhost:8000";

const getInvoiceKey = (invoice) => String(invoice?.id || invoice?.ticket_id || invoice?.invoice_number || "");

const getInvoiceAmount = (invoice) => {
  const fields = ["amount_due", "due_amount", "balance_due", "total_amount", "grand_total", "total", "amount"];
  for (const field of fields) {
    const amount = Number(invoice?.[field]);
    if (Number.isFinite(amount)) {
      return amount;
    }
  }

  return 0;
};

const formatCurrency = (value) =>
  new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: Number(value) % 1 === 0 ? 0 : 2,
  }).format(Number(value) || 0);

export default function DeliveryUpload({ approvedInvoices = [], adminUser, onReviewSaved }) {
  const [file, setFile] = useState(null);
  const [selectedInvoiceId, setSelectedInvoiceId] = useState("");
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState(null);
  const [error, setError] = useState("");
  const [showSuccessModal, setShowSuccessModal] = useState(false);
  const [reviewRating, setReviewRating] = useState("5");
  const [reviewText, setReviewText] = useState("");
  const [reviewSaving, setReviewSaving] = useState(false);
  const [reviewMessage, setReviewMessage] = useState("");

  const selectedInvoice =
    approvedInvoices.find((invoice) => String(invoice.id) === String(selectedInvoiceId)) || approvedInvoices[0] || null;

  const handleSubmit = async (event) => {
    event.preventDefault();
    if (!selectedInvoice) {
      setError("Select an approved invoice first.");
      return;
    }

    if (!file) {
      setError("Please choose a delivery note to upload.");
      return;
    }

    setLoading(true);
    setError("");
    setResult(null);

    const formData = new FormData();
    if (Number.isInteger(selectedInvoice.id)) {
      formData.append("invoice_id", String(selectedInvoice.id));
    }
    formData.append("selected_invoice", JSON.stringify(selectedInvoice));
    formData.append("file", file);

    try {
      const response = await fetch(`${API_BASE_URL}/upload-delivery-note`, {
        method: "POST",
        body: formData,
      });

      if (!response.ok) {
        let errorMessage = "Upload failed.";
        try {
          const errorBody = await response.json();
          errorMessage = errorBody.detail || errorBody.message || errorMessage;
        } catch {
          // Keep the fallback message when the backend does not return JSON.
        }
        throw new Error(errorMessage);
      }

      const data = await response.json();
      setResult(data);
      if (data.status === "matched") {
        setReviewMessage("");
        setShowSuccessModal(true);
      }
    } catch (submissionError) {
      setError(submissionError.message || "Upload failed.");
    } finally {
      setLoading(false);
    }
  };

  const handleSaveReview = async () => {
    setReviewSaving(true);
    setReviewMessage("");

    const { error: reviewError } = await saveSupplierAdminReview({
      adminUser,
      supplierId: result?.supplier_id || selectedInvoice?.supplier_id,
      supplierName: result?.supplier_name || selectedInvoice?.supplier_name,
      invoice: selectedInvoice,
      rating: reviewRating,
      reviewText,
    });

    if (reviewError) {
      setReviewMessage(reviewError);
      setReviewSaving(false);
      return;
    }

    setReviewMessage("Supplier review saved successfully.");
    if (onReviewSaved) {
      await onReviewSaved();
    }
    setReviewSaving(false);
  };

  const cardState = result?.status === "matched" ? "matched" : result ? "disputed" : "";

  return (
    <section className={`panel ${cardState}`}>
      <div className="panel-header">
        <p className="panel-kicker">Delivery Reconciliation</p>
        <h2>Received Goods Check</h2>
        <p className="panel-copy">
          Choose from admin-approved invoices, upload the delivery note, and check whether the PO number, item code, and quantity match.
        </p>
      </div>
      <div className="delivery-summary-strip">
        <div className="delivery-summary-card">
          <span>Approved Invoices</span>
          <strong>{approvedInvoices.length}</strong>
        </div>
        <div className="delivery-summary-card">
          <span>Selected Invoice</span>
          <strong>{selectedInvoice?.invoice_number || selectedInvoice?.po_number || "-"}</strong>
        </div>
      </div>
      <form className="upload-form" onSubmit={handleSubmit}>
        <label className="upload-input">
          <span>Select approved invoice</span>
          <select
            value={selectedInvoiceId}
            onChange={(event) => setSelectedInvoiceId(event.target.value)}
            disabled={loading || !approvedInvoices.length}
          >
            {!approvedInvoices.length ? <option value="">No approved invoices available</option> : null}
            {approvedInvoices.map((invoice) => (
              <option key={getInvoiceKey(invoice)} value={invoice.id}>
                {`${invoice.invoice_number || invoice.po_number || `INV-${invoice.id}`} | ${invoice.supplier_name || invoice.supplier_id || "-"} | ${formatCurrency(getInvoiceAmount(invoice))}`}
              </option>
            ))}
          </select>
        </label>
        <label className="upload-input">
          <span>PDF, DOCX, or image</span>
          <input
            type="file"
            accept=".pdf,.docx,.png,.jpg,.jpeg"
            onChange={(event) => setFile(event.target.files?.[0] ?? null)}
          />
        </label>
        <button type="submit" disabled={loading}>
          {loading ? "Checking..." : "Upload received note"}
        </button>
      </form>
      {error ? <p className="message error">{error}</p> : null}
      {result ? (
        <div className="result-block">
          <p className="status-line">
            Status: <strong>{result.status}</strong>
          </p>
          <p>Invoice: {result.invoice_number || selectedInvoice?.invoice_number || selectedInvoice?.po_number || "-"}</p>
          <p>Delivery ID: {result.delivery_id || "Not saved"}</p>
          <p>Issues: {result.issues.length ? result.issues.join(", ") : "None"}</p>
          {result.success_message ? <p className="delivery-success-copy">{result.success_message}</p> : null}
          {result.comparison?.length ? (
            <div className="delivery-comparison-list">
              {result.comparison.map((item) => (
                <div key={item.field} className={item.matches ? "delivery-compare-row matched" : "delivery-compare-row disputed"}>
                  <div>
                    <span>{item.field}</span>
                    <strong>{item.matches ? "Match" : "Mismatch"}</strong>
                  </div>
                  <p>Invoice: {item.invoice_value}</p>
                  <p>Delivery note: {item.delivery_value}</p>
                </div>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}
      {showSuccessModal ? (
        <div className="delivery-modal-backdrop">
          <div className="delivery-modal">
            <p className="panel-kicker">Delivery Verified</p>
            <h3>Delivery note is 100% correct</h3>
            <p>The order is delivered successfully. You can optionally add an admin review for this supplier.</p>

            <label className="upload-input">
              <span>Supplier Rating (Optional)</span>
              <select value={reviewRating} onChange={(event) => setReviewRating(event.target.value)} disabled={reviewSaving}>
                <option value="5">5 - Excellent</option>
                <option value="4">4 - Good</option>
                <option value="3">3 - Average</option>
                <option value="2">2 - Needs Improvement</option>
                <option value="1">1 - Poor</option>
              </select>
            </label>

            <label className="upload-input">
              <span>Admin Review (Optional)</span>
              <textarea
                rows={4}
                value={reviewText}
                onChange={(event) => setReviewText(event.target.value)}
                placeholder="Supplier delivered on time, packaging was good, items matched the invoice..."
                disabled={reviewSaving}
              />
            </label>

            {reviewMessage ? (
              <div className={`feedback ${reviewMessage.includes("successfully") ? "success" : "error"}`}>{reviewMessage}</div>
            ) : null}

            <div className="delivery-modal-actions">
              <button type="button" className="primary-action" onClick={handleSaveReview} disabled={reviewSaving}>
                {reviewSaving ? "Saving..." : "Save Review"}
              </button>
              <button type="button" className="ghost-action" onClick={() => setShowSuccessModal(false)} disabled={reviewSaving}>
                Skip For Now
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </section>
  );
}
