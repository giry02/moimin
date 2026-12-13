import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { AccountProvider } from '../AccountProvider';
import { CustomerErrorBoundary } from '../CustomerErrorBoundary';
import { LocaleProvider } from '../locale';
import { PublicReviewProvider } from '../publicReview';
import { getPlacePhotos } from '../PhotoPlaceCard';
import { placeCatalog } from '../data';
import GroupSite from './GroupSite';
import '../styles.css';
import '../theme.css';
import '../product-ux-refinement.css';
import '../navigation-spacing.css';
import '../consumer-density.css';
import './group-site.css';

const publicPlaces = placeCatalog.map(place => ({ ...place, photos: getPlacePhotos(place, true) }));

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <LocaleProvider>
      <AccountProvider>
        <CustomerErrorBoundary onHome={() => window.location.assign(import.meta.env.BASE_URL)}>
          <PublicReviewProvider baseline={publicPlaces}><GroupSite/></PublicReviewProvider>
        </CustomerErrorBoundary>
      </AccountProvider>
    </LocaleProvider>
  </StrictMode>,
);
