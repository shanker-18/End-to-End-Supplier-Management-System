# End-to-End Supplier Management

This project is a supplier-chain and procurement management website for handling the full flow between admins and suppliers in one place. It helps teams create purchase requests, find suitable suppliers, collect invoices, validate delivery documents, verify payment proofs, and use an AI-powered support chatbot.

## What This Website Is Used For

This website is built for organizations that want to manage supplier operations digitally instead of doing everything through calls, chats, spreadsheets, and scattered documents.

With this system, an admin can:

- create RFP or procurement requests
- view supplier recommendations
- send requests to suppliers
- review supplier invoices
- check delivery notes
- verify payment-related documents
- track support and operational updates

At the same time, a supplier can:

- create an account and sign in
- complete their company and banking profile
- receive requests from the admin
- generate invoice drafts with AI assistance
- submit invoices for review
- upload verification documents
- receive notifications and payment updates

## How The Website Works

The application has two main user roles:

1. Admin
2. Supplier

After login, the user sees a dashboard based on their role.

### Admin Flow

The admin dashboard is the central control panel for procurement and supplier operations.

Main sections available to the admin:

- `Dashboard`: shows high-level stats like suppliers, orders, invoices, and payments due
- `RFP (Create Request)`: create and save procurement requests
- `Recommended Suppliers`: find suitable suppliers for a selected request
- `Supplier Management`: review supplier details and records
- `Invoices`: review invoice submissions from suppliers
- `Delivery Check`: upload and validate delivery notes
- `Payments`: manage invoice payments and verify payment-related details
- `Issues/Support`: access support cases and the chatbot

Typical admin workflow:

1. Create an RFP with product name, category, quantity, and description.
2. Review recommended suppliers for that request.
3. Send the request to the selected supplier.
4. Wait for the supplier to prepare and submit an invoice.
5. Review the invoice and move it forward for payment.
6. Validate delivery notes and payment proof when needed.

### Supplier Flow

The supplier dashboard is designed for responding to admin requests and submitting business documents.

Typical supplier workflow:

1. Register as a supplier and sign in.
2. Complete the supplier profile with company, GST, PAN, address, and bank details.
3. View incoming requests sent by the admin.
4. Open a request and fill in invoice details like PO number, quantity, unit price, taxes, and notes.
5. Use Gemini-based AI support to generate an invoice draft.
6. Review the draft and submit it to the admin.
7. Upload required proof documents if requested.
8. Check notifications for payment and status updates.

## Main Features

### 1. Role-Based Authentication

Users can sign in either as:

- `Admin`
- `Supplier`

Each role gets a different interface and access level.

### 2. RFP Creation And Tracking

Admins can create procurement requests with:

- product name
- category
- quantity
- requirement description

These requests are stored and can be reviewed later from the dashboard.

### 3. Supplier Recommendation

The system can recommend suppliers based on the RFP details such as:

- product type
- category
- quantity
- matching supplier profile

This helps admins quickly identify the best supplier options.

### 4. Supplier Profile And Verification

Suppliers can maintain a profile with business and payment details, including:

- company information
- contact details
- GST and PAN
- government ID information
- bank account and IFSC details

The platform also supports uploading proof documents for verification.

### 5. AI-Assisted Invoice Drafting

Suppliers can enter invoice-related details and generate an invoice draft using Gemini integration. This helps reduce manual effort and gives a structured draft before submission.

### 6. Invoice Review And Payment Processing

Admins can review submitted invoices and move them through the approval and payment flow.

### 7. Delivery Note Validation

Admins can upload a delivery note and compare it against the selected invoice context to detect mismatches or issues.

### 8. Payment Proof Verification

The system can verify uploaded payment proof files against expected values such as:

- paid amount
- account number
- IFSC code
- payment reference

This helps reduce errors and fraud risk in the payment process.

### 9. Chatbot Support

The chatbot provides a support layer for operational queries. Access depends on the authenticated user role and permissions.

## How A User Can Use The Website

### For Admin Users

1. Sign in as `Admin`.
2. Open the `RFP` section and create a request.
3. Go to `Recommended Suppliers` to find supplier matches.
4. Send the request to a supplier.
5. Monitor invoice submissions in `Invoices`.
6. Use `Delivery Check` to validate delivery documents.
7. Use `Payments` to review or verify payment details.
8. Use `Issues/Support` for help and chatbot-based support.

### For Supplier Users

1. Register as a `Supplier`.
2. Sign in and complete the supplier profile.
3. Wait for an admin request to appear in the dashboard.
4. Open the request and enter invoice data.
5. Generate the invoice draft.
6. Submit the invoice to the admin.
7. Upload supporting proof documents if required.
8. Check notifications for updates.

## Tech Stack

- `Frontend`: React + Vite
- `Backend`: FastAPI
- `Database/Auth/Storage`: Supabase
- `AI Integration`: Gemini

## Backend Setup

1. Create `.env` from `.env.example`
2. Install dependencies with `pip install -r requirements.txt`
3. Start the API with `uvicorn app.main:app --reload --port 8000`

## Frontend Setup

1. From `frontend/`, install dependencies with `npm install`
2. Start Vite with `npm run dev`

## Summary

This website is an end-to-end supplier management platform that connects procurement, supplier collaboration, invoice processing, delivery validation, payment proof verification, and support workflows in a single system.
## For login and use purpose
q. Admin: 
user: manian.vjs@gmail.com
Pass: Manian@18
2. Supplier: 
User: 2217011@nec.edu.in or vedanthamj@gmail.com
Pass: Manian@18
