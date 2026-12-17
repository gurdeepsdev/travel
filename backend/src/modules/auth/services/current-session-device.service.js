import Sessions from '../repositories/sessions.repository.js';
import Mapper from '../mappers/session.mapper.js';
import SessionExpiredError from '../../../core/errors/auth/session-expired.error.js';

export default {
  async update({sessionId,userId,deviceName,deviceType}) {
    const session=await Sessions.updateCurrentDevice({sessionId,userId,deviceName,deviceType});
    if(!session)throw new SessionExpiredError();
    return {session:Mapper.toResponse(session,sessionId)};
  },
};
