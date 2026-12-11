import {createVisitReviewRouter} from './visit-review.routes.js';
import {authenticateDashboardReviewer} from './dashboard-auth.js';
export default createVisitReviewRouter({authenticate:authenticateDashboardReviewer,
  basePath:'/api/v1/integrations/dashboard/visit-verifications'});
