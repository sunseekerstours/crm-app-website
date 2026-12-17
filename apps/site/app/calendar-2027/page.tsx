import type { Metadata } from 'next';
import Calendar2027Client from '@/components/Calendar2027Client';
import './calendar2027.css';

export const metadata: Metadata = {
  title: '2027 Travel Calendar | Sunseekers Tours',
  description:
    'Explore Sunseekers Tours 2027 Domestic Ghana and Outbound International departures — Accra Sunset, Kayaking, Cape Escape, Dubai, Cairo, Ethiopia, Bali, Zanzibar, Nairobi & São Tomé.',
};

export const revalidate = 60;

export default function Calendar2027Page() {
  return <Calendar2027Client />;
}
