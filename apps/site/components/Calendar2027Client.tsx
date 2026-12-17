'use client';

import { useMemo, useState } from 'react';
import { apiPost } from '@/lib/api';
import { MAIN_WEBSITE_URL } from '@/lib/campaigns';
import {
  CALENDAR_2027_CAMPAIGN,
  CALENDAR_2027_TRIPS,
  type Calendar2027Trip,
  type TripCategory,
} from '@/lib/calendar2027Trips';

interface InquiryResponse {
  success: boolean;
  leadId: string;
  message: string;
}

const WHATSAPP_NUMBER = '233202044102';

export default function Calendar2027Client() {
  const [category, setCategory] = useState<'ALL' | TripCategory>('ALL');
  const [monthFilter, setMonthFilter] = useState<string>('ALL');
  const [search, setSearch] = useState('');

  // Booking Modal State
  const [selectedTrip, setSelectedTrip] = useState<Calendar2027Trip | null>(null);
  const [bookingForm, setBookingForm] = useState({
    fullName: '',
    email: '',
    phone: '',
    travelers: '1 Person (Join Group)',
    notes: '',
  });
  const [bookingSubmitting, setBookingSubmitting] = useState(false);
  const [bookingError, setBookingError] = useState<string | null>(null);
  const [bookingResult, setBookingResult] = useState<InquiryResponse | null>(null);

  // VIP Waitlist State
  const [waitlistForm, setWaitlistForm] = useState({
    fullName: '',
    email: '',
    phone: '',
    interest: 'Both Domestic & Outbound 2027 Trips',
  });
  const [waitlistSubmitting, setWaitlistSubmitting] = useState(false);
  const [waitlistError, setWaitlistError] = useState<string | null>(null);
  const [waitlistResult, setWaitlistResult] = useState<InquiryResponse | null>(null);

  const monthOptions = useMemo(() => {
    const seen = new Set<string>();
    for (const t of CALENDAR_2027_TRIPS) seen.add(t.monthGroup);
    return Array.from(seen);
  }, []);

  const filteredTrips = useMemo(() => {
    const q = search.trim().toLowerCase();
    return CALENDAR_2027_TRIPS.filter((t) => {
      if (category !== 'ALL' && t.category !== category) return false;
      if (monthFilter !== 'ALL' && t.monthGroup !== monthFilter) return false;
      if (!q) return true;
      return (
        t.title.toLowerCase().includes(q) ||
        t.location.toLowerCase().includes(q) ||
        t.dateLabel.toLowerCase().includes(q) ||
        t.subtitle.toLowerCase().includes(q)
      );
    });
  }, [category, monthFilter, search]);

  const domesticTrips = filteredTrips.filter((t) => t.category === 'DOMESTIC');
  const outboundTrips = filteredTrips.filter((t) => t.category === 'OUTBOUND');

  function openBookingModal(trip: Calendar2027Trip) {
    setSelectedTrip(trip);
    setBookingError(null);
    setBookingResult(null);
  }

  async function handleBookSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedTrip) return;
    setBookingSubmitting(true);
    setBookingError(null);
    try {
      const tourLabel = `${selectedTrip.title} (${selectedTrip.dateLabel}${selectedTrip.duration ? ` • ${selectedTrip.duration}` : ''})`;
      const res = await apiPost<InquiryResponse>('/public/inquiries', {
        fullName: bookingForm.fullName.trim(),
        email: bookingForm.email.trim(),
        phone: bookingForm.phone.trim(),
        whatsapp: bookingForm.phone.trim(),
        serviceType: 'TOUR',
        destination: selectedTrip.location,
        interestedTour: tourLabel,
        category: `${selectedTrip.category} • ${selectedTrip.code}`,
        startDate: selectedTrip.startDateIso,
        endDate: selectedTrip.endDateIso,
        guests: bookingForm.travelers,
        message:
          bookingForm.notes.trim() ||
          `2027 Calendar Booking Request: ${tourLabel} (${selectedTrip.location})`,
        campaign: CALENDAR_2027_CAMPAIGN,
        landingPage: `calendar-2027-${selectedTrip.id}`,
        leadSource: 'WEBSITE',
      });
      setBookingResult(res);
    } catch (err: unknown) {
      setBookingError(
        err instanceof Error
          ? err.message
          : 'Could not submit your booking right now. Please call +233 20 204 4102.',
      );
    } finally {
      setBookingSubmitting(false);
    }
  }

  async function handleWaitlistSubmit(e: React.FormEvent) {
    e.preventDefault();
    setWaitlistSubmitting(true);
    setWaitlistError(null);
    try {
      const res = await apiPost<InquiryResponse>('/public/inquiries', {
        fullName: waitlistForm.fullName.trim(),
        email: waitlistForm.email.trim(),
        phone: waitlistForm.phone.trim(),
        whatsapp: waitlistForm.phone.trim(),
        serviceType: 'TOUR',
        destination: '2027 Upcoming Drops',
        interestedTour: waitlistForm.interest,
        message: `VIP Early Access Request for upcoming 2027 Calendar trips (${waitlistForm.interest})`,
        campaign: `${CALENDAR_2027_CAMPAIGN} VIP Waitlist`,
        landingPage: 'calendar-2027-waitlist',
        leadSource: 'WEBSITE',
      });
      setWaitlistResult(res);
    } catch (err: unknown) {
      setWaitlistError(
        err instanceof Error ? err.message : 'Unable to save request. Please try again.',
      );
    } finally {
      setWaitlistSubmitting(false);
    }
  }

  function renderCard(trip: Calendar2027Trip) {
    return (
      <article key={trip.id} className="cal27-card">
        <div className="cal27-card-media">
          <img src={trip.image} alt={`${trip.title} — ${trip.location}`} loading="lazy" />
          <div className="cal27-card-badges">
            <span className="cal27-badge-cat">
              {trip.category === 'DOMESTIC' ? '🇬🇭 DOMESTIC' : '✈️ OUTBOUND'} • {trip.code.toUpperCase()}
            </span>
            <span className="cal27-badge-date">{trip.dateLabel}</span>
          </div>
        </div>
        <div className="cal27-card-body">
          <div className="cal27-card-loc">{trip.location}</div>
          <h3 className="cal27-card-title">{trip.title}</h3>
          <p className="cal27-card-sub">{trip.subtitle}</p>
          <ul className="cal27-highlights">
            {trip.highlights.map((h) => (
              <li key={h}>{h}</li>
            ))}
          </ul>
          <div className="cal27-card-footer">
            <span className="cal27-duration">{trip.duration}</span>
            <button
              type="button"
              className="cal27-book-btn"
              onClick={() => openBookingModal(trip)}
            >
              Book This Trip →
            </button>
          </div>
        </div>
      </article>
    );
  }

  return (
    <div className="cal27-shell">
      {/* Header */}
      <header className="cal27-header">
        <div className="cal27-header-inner">
          <a
            href={MAIN_WEBSITE_URL}
            className="cal27-brand"
            target="_blank"
            rel="noopener noreferrer"
          >
            <img src="/logo.png" alt="Sunseekers Tours" />
            <div>
              <span className="cal27-brand-title">Sunseekers Tours</span>
              <span className="cal27-brand-sub">Official 2027 Travel Calendar</span>
            </div>
          </a>

          <div className="cal27-header-actions">
            <a
              href={MAIN_WEBSITE_URL}
              className="cal27-header-link"
              target="_blank"
              rel="noopener noreferrer"
            >
              Main Website ↗
            </a>
            <button
              type="button"
              className="cal27-header-cta"
              onClick={() => openBookingModal(CALENDAR_2027_TRIPS[0])}
            >
              Reserve a Spot
            </button>
          </div>
        </div>
      </header>

      {/* Hero */}
      <section className="cal27-hero">
        <div className="cal27-hero-inner">
          <div>
            <span className="cal27-eyebrow">2027 Official Departure Schedule • Open for Reservations</span>
            <h1>Explore Our 2027 Domestic &amp; International Trips</h1>
            <p>
              Plan your entire 2027 with Sunseekers Tours — from Ghana sunset cruises, kayaking, and
              beach camps to Dubai, Zanzibar, Cairo, Ethiopia, Bali, Nairobi, and São Tomé. Pick any
              departure below to reserve your seat or request a group quote directly with our desk.
            </p>
            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
              <button
                type="button"
                className="cal27-book-btn"
                style={{ padding: '12px 20px', fontSize: 14, background: '#f37023' }}
                onClick={() => setCategory('DOMESTIC')}
              >
                🇬🇭 View Domestic Tours (7)
              </button>
              <button
                type="button"
                className="cal27-book-btn"
                style={{ padding: '12px 20px', fontSize: 14, background: 'rgba(255,255,255,0.14)', border: '1px solid rgba(255,255,255,0.3)' }}
                onClick={() => setCategory('OUTBOUND')}
              >
                ✈️ View Outbound Tours (9)
              </button>
            </div>
          </div>

          <div className="cal27-hero-stats">
            <div>
              <div className="cal27-stat-val">16+</div>
              <div className="cal27-stat-lbl">2027 Departures</div>
            </div>
            <div>
              <div className="cal27-stat-val">7</div>
              <div className="cal27-stat-lbl">Ghana Escapes</div>
            </div>
            <div>
              <div className="cal27-stat-val">9</div>
              <div className="cal27-stat-lbl">Global Tours</div>
            </div>
          </div>
        </div>
      </section>

      {/* Main Content */}
      <main className="cal27-container">
        {/* Filter Bar */}
        <div className="cal27-filter-bar">
          <div className="cal27-tabs">
            <button
              type="button"
              className={`cal27-tab ${category === 'ALL' ? 'active' : ''}`}
              onClick={() => setCategory('ALL')}
            >
              All 2027 Trips ({CALENDAR_2027_TRIPS.length})
            </button>
            <button
              type="button"
              className={`cal27-tab ${category === 'DOMESTIC' ? 'active' : ''}`}
              onClick={() => setCategory('DOMESTIC')}
            >
              🇬🇭 Domestic Ghana (7)
            </button>
            <button
              type="button"
              className={`cal27-tab ${category === 'OUTBOUND' ? 'active' : ''}`}
              onClick={() => setCategory('OUTBOUND')}
            >
              ✈️ Outbound International (9)
            </button>
          </div>

          <div className="cal27-controls">
            <select
              className="cal27-select"
              value={monthFilter}
              onChange={(e) => setMonthFilter(e.target.value)}
              aria-label="Filter by month"
            >
              <option value="ALL">All Months (2027)</option>
              {monthOptions.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
            <input
              type="search"
              className="cal27-input"
              placeholder="Search destination (Dubai, Zanzibar, Ada...)"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
        </div>

        {/* Domestic Section */}
        {domesticTrips.length > 0 && (
          <section>
            <div className="cal27-section-head">
              <h2>🇬🇭 Domestic Ghana Tours (2027)</h2>
              <span>{domesticTrips.length} curated experience{domesticTrips.length === 1 ? '' : 's'}</span>
            </div>
            <div className="cal27-grid">{domesticTrips.map(renderCard)}</div>
          </section>
        )}

        {/* Outbound Section */}
        {outboundTrips.length > 0 && (
          <section>
            <div className="cal27-section-head">
              <h2>✈️ Outbound International Tours (2027)</h2>
              <span>{outboundTrips.length} signature departure{outboundTrips.length === 1 ? '' : 's'}</span>
            </div>
            <div className="cal27-grid">{outboundTrips.map(renderCard)}</div>
          </section>
        )}

        {filteredTrips.length === 0 && (
          <div style={{ textAlign: 'center', padding: '48px 20px', background: '#fff', borderRadius: 14, border: '1px solid #e2e8f0', marginBottom: 32 }}>
            <p style={{ margin: '0 0 12px', color: '#475569', fontSize: 15 }}>
              No 2027 trips match your current filter.
            </p>
            <button
              type="button"
              className="cal27-book-btn"
              onClick={() => {
                setCategory('ALL');
                setMonthFilter('ALL');
                setSearch('');
              }}
            >
              Show All 2027 Trips
            </button>
          </div>
        )}

        {/* More Trips Coming Soon / VIP Waitlist */}
        <section className="cal27-waitlist">
          <div>
            <span className="cal27-eyebrow">More 2027 Departures Coming Soon</span>
            <h3>Get First Access When New 2027 Tours Drop</h3>
            <p>
              More domestic &amp; international dates are being added to our 2027 calendar. Leave your
              details to get early-bird rates and custom group quotes straight from Sunseekers CRM.
            </p>
          </div>

          <div>
            {waitlistResult ? (
              <div style={{ background: 'rgba(16, 185, 129, 0.16)', border: '1px solid #34d399', borderRadius: 12, padding: 18 }}>
                <strong style={{ display: 'block', fontSize: 15, marginBottom: 6 }}>
                  ✅ You’re on the 2027 VIP List!
                </strong>
                <p style={{ margin: 0, fontSize: 13.5, color: '#ecfdf5' }}>
                  Reference: <strong>SST-{waitlistResult.leadId.slice(0, 8).toUpperCase()}</strong>. Our
                  travel desk has received your request and will keep you updated.
                </p>
              </div>
            ) : (
              <form onSubmit={handleWaitlistSubmit} className="cal27-waitlist-form">
                {waitlistError && (
                  <div style={{ background: '#7f1d1d', color: '#fecaca', padding: '8px 12px', borderRadius: 8, fontSize: 13 }}>
                    {waitlistError}
                  </div>
                )}
                <div className="cal27-waitlist-row">
                  <input
                    required
                    placeholder="Full Name *"
                    value={waitlistForm.fullName}
                    onChange={(e) => setWaitlistForm({ ...waitlistForm, fullName: e.target.value })}
                    style={{ padding: '10px 12px', borderRadius: 8, border: 'none', fontSize: 14 }}
                  />
                  <input
                    required
                    type="tel"
                    placeholder="Phone / WhatsApp *"
                    value={waitlistForm.phone}
                    onChange={(e) => setWaitlistForm({ ...waitlistForm, phone: e.target.value })}
                    style={{ padding: '10px 12px', borderRadius: 8, border: 'none', fontSize: 14 }}
                  />
                </div>
                <div className="cal27-waitlist-row">
                  <input
                    required
                    type="email"
                    placeholder="Email Address *"
                    value={waitlistForm.email}
                    onChange={(e) => setWaitlistForm({ ...waitlistForm, email: e.target.value })}
                    style={{ padding: '10px 12px', borderRadius: 8, border: 'none', fontSize: 14 }}
                  />
                  <select
                    value={waitlistForm.interest}
                    onChange={(e) => setWaitlistForm({ ...waitlistForm, interest: e.target.value })}
                    style={{ padding: '10px 12px', borderRadius: 8, border: 'none', fontSize: 14 }}
                  >
                    <option value="Both Domestic & Outbound 2027 Trips">Both Domestic &amp; Outbound</option>
                    <option value="Domestic Ghana 2027 Trips">Domestic Ghana Only</option>
                    <option value="Outbound International 2027 Trips">Outbound International Only</option>
                    <option value="Corporate / Group Custom Charter">Corporate / Group Charter</option>
                  </select>
                </div>
                <button
                  type="submit"
                  className="cal27-book-btn"
                  style={{ background: '#f37023', padding: '11px 16px', fontSize: 14 }}
                  disabled={waitlistSubmitting}
                >
                  {waitlistSubmitting ? 'Saving…' : 'Notify Me & Request 2027 Updates →'}
                </button>
              </form>
            )}
          </div>
        </section>
      </main>

      {/* Footer */}
      <footer className="cal27-footer">
        <div className="cal27-footer-inner">
          <span>
            <strong>Sunseekers Tours Ltd.</strong> • Accra, Ghana •{' '}
            <a href="tel:+233202044102">+233 20 204 4102</a> /{' '}
            <a href="tel:+233244311267">+233 244 311 267</a>
          </span>
          <a href={MAIN_WEBSITE_URL} target="_blank" rel="noopener noreferrer">
            Visit sunseekerstours.com →
          </a>
        </div>
      </footer>

      {/* Booking Modal */}
      {selectedTrip && (
        <div className="cal27-modal-backdrop" onClick={() => setSelectedTrip(null)}>
          <div className="cal27-modal" onClick={(e) => e.stopPropagation()}>
            <div className="cal27-modal-head">
              <div>
                <div style={{ fontSize: 11.5, color: '#fbbf24', fontWeight: 700, textTransform: 'uppercase' }}>
                  {selectedTrip.category} • {selectedTrip.code} • {selectedTrip.dateLabel}
                </div>
                <h3 style={{ margin: '4px 0 0', fontSize: 19, fontWeight: 800 }}>
                  Book: {selectedTrip.title}
                </h3>
                <div style={{ fontSize: 12.5, color: '#cbd5e1', marginTop: 2 }}>
                  {selectedTrip.location} ({selectedTrip.duration})
                </div>
              </div>
              <button
                type="button"
                onClick={() => setSelectedTrip(null)}
                aria-label="Close booking form"
                style={{
                  background: 'rgba(255,255,255,0.14)',
                  border: 'none',
                  color: '#fff',
                  width: 30,
                  height: 30,
                  borderRadius: '50%',
                  cursor: 'pointer',
                  fontSize: 16,
                  fontWeight: 800,
                }}
              >
                ×
              </button>
            </div>

            <div className="cal27-modal-body">
              {bookingResult ? (
                <div style={{ textAlign: 'center', padding: '12px 4px' }}>
                  <div style={{ fontSize: 34, marginBottom: 8 }}>🎉</div>
                  <h4 style={{ margin: '0 0 8px', fontSize: 19, color: '#065f46' }}>
                    Booking Request Received!
                  </h4>
                  <p style={{ margin: '0 0 14px', fontSize: 14, color: '#334155', lineHeight: 1.55 }}>
                    Your reservation request for <strong>{selectedTrip.title}</strong> ({selectedTrip.dateLabel}) has been logged in Sunseekers CRM.
                  </p>
                  <div style={{ background: '#ecfdf5', border: '1px solid #6ee7b7', borderRadius: 10, padding: 12, marginBottom: 16, fontSize: 13.5, color: '#065f46' }}>
                    Reference ID: <strong>SST-{bookingResult.leadId.slice(0, 8).toUpperCase()}</strong>
                  </div>
                  <div style={{ display: 'flex', gap: 10, justifyContent: 'center', flexWrap: 'wrap' }}>
                    <a
                      href={`https://wa.me/${WHATSAPP_NUMBER}?text=${encodeURIComponent(
                        `Hello Sunseekers Tours! I just booked "${selectedTrip.title}" (${selectedTrip.dateLabel}) on the 2027 Travel Calendar. Name: ${bookingForm.fullName} | Ref: SST-${bookingResult.leadId.slice(0, 8).toUpperCase()}`,
                      )}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      style={{
                        background: '#16a34a',
                        color: '#fff',
                        textDecoration: 'none',
                        padding: '10px 16px',
                        borderRadius: 9,
                        fontSize: 13.5,
                        fontWeight: 700,
                      }}
                    >
                      Continue on WhatsApp →
                    </a>
                    <button
                      type="button"
                      onClick={() => setSelectedTrip(null)}
                      style={{
                        background: '#e2e8f0',
                        color: '#0f172a',
                        border: 'none',
                        padding: '10px 16px',
                        borderRadius: 9,
                        fontSize: 13.5,
                        fontWeight: 700,
                        cursor: 'pointer',
                      }}
                    >
                      Close
                    </button>
                  </div>
                </div>
              ) : (
                <form onSubmit={handleBookSubmit}>
                  {bookingError && (
                    <div style={{ background: '#fef2f2', border: '1px solid #fca5a5', color: '#991b1b', padding: '9px 12px', borderRadius: 8, fontSize: 13, marginBottom: 12 }}>
                      {bookingError}
                    </div>
                  )}

                  <div className="cal27-field">
                    <label>Full Name *</label>
                    <input
                      required
                      placeholder="e.g. Kwame Mensah"
                      value={bookingForm.fullName}
                      onChange={(e) => setBookingForm({ ...bookingForm, fullName: e.target.value })}
                    />
                  </div>

                  <div className="cal27-field">
                    <label>Email Address *</label>
                    <input
                      required
                      type="email"
                      placeholder="you@example.com"
                      value={bookingForm.email}
                      onChange={(e) => setBookingForm({ ...bookingForm, email: e.target.value })}
                    />
                  </div>

                  <div className="cal27-field">
                    <label>Phone / WhatsApp Number *</label>
                    <input
                      required
                      type="tel"
                      placeholder="e.g. 024 431 1267"
                      value={bookingForm.phone}
                      onChange={(e) => setBookingForm({ ...bookingForm, phone: e.target.value })}
                    />
                  </div>

                  <div className="cal27-field">
                    <label>Number of Travelers</label>
                    <select
                      value={bookingForm.travelers}
                      onChange={(e) => setBookingForm({ ...bookingForm, travelers: e.target.value })}
                    >
                      <option value="1 Person (Join Group)">1 Person (Join Group)</option>
                      <option value="2 People (Couple / Friends)">2 People (Couple / Friends)</option>
                      <option value="3–5 People (Small Group)">3–5 People (Small Group)</option>
                      <option value="6–15 People (Group)">6–15 People (Group)</option>
                      <option value="16+ Pax (Corporate / Private)">16+ Pax (Corporate / Private)</option>
                    </select>
                  </div>

                  <div className="cal27-field">
                    <label>Notes / Special Requests (Optional)</label>
                    <textarea
                      rows={2}
                      placeholder="Room preference, visa assistance, pickup point, or questions..."
                      value={bookingForm.notes}
                      onChange={(e) => setBookingForm({ ...bookingForm, notes: e.target.value })}
                    />
                  </div>

                  <button
                    type="submit"
                    className="cal27-book-btn"
                    style={{ width: '100%', padding: '11px 16px', fontSize: 14.5 }}
                    disabled={bookingSubmitting}
                  >
                    {bookingSubmitting ? 'Submitting to Sunseekers CRM…' : 'Confirm Reservation Request →'}
                  </button>
                </form>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
