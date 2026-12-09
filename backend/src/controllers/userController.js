import User from '../models/User.js';
import bcrypt from 'bcryptjs';
import logger from '../utils/logger.js';
import { clearUserSessionCache } from '../middleware/authMiddleware.js';
import { clearUserQuotaCache } from '../utils/downloadQuotaGuard.js';

const parseBoolean = (val, defaultValue = true) => {
  if (val === undefined || val === null) return defaultValue;
  if (typeof val === 'boolean') return val;
  const str = String(val).trim().toLowerCase();
  if (str === 'yes' || str === 'true' || str === '1') return true;
  if (str === 'no' || str === 'false' || str === '0') return false;
  return defaultValue;
};

const escapeRegex = (string) => {
  if (string == null) return '';
  return String(string).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
};

export const getUsers = async (req, res, next) => {
  try {
    const { search, email, status, isSpammer, page = 1, limit = 50 } = req.query;

    // Strictly query only standard users (exclude Administrators who belong to Manage Admins)
    const query = { 
      role: { $ne: 'Administrator' },
      isDeleted: { $ne: true } 
    };

    if (search && search.trim()) {
      const s = search.trim();
      const sRegex = new RegExp(escapeRegex(s), 'i');
      query.$or = [
        { fullName: sRegex },
        { username: sRegex },
        { loginId: sRegex },
        { email: sRegex },
        { agencyName: sRegex },
        { companyName: sRegex },
        { contactNumber: sRegex }
      ];
    }

    if (email && email.trim()) {
      const eRegex = new RegExp(escapeRegex(email.trim()), 'i');
      query.email = eRegex;
    }

    if (isSpammer !== undefined && isSpammer !== 'all') {
      query.isSpammer = parseBoolean(isSpammer, false);
    }

    const baseQuery = { ...query };

    if (status && String(status).toLowerCase() !== 'all') {
      const normalizedStatus = String(status).trim().toLowerCase();
      if (normalizedStatus === 'active') {
        query.status = { $in: ['ACTIVE', 'active', 'Active'] };
      } else if (normalizedStatus === 'inactive') {
        query.status = { $in: ['INACTIVE', 'inactive', 'Inactive'] };
      } else if (normalizedStatus === 'pending' || normalizedStatus === 'pending_approval') {
        query.status = { $in: ['PENDING_APPROVAL', 'pending_approval', 'Pending_Approval'] };
      } else {
        query.status = { $regex: new RegExp(`^${escapeRegex(status.trim())}$`, 'i') };
      }
    }

    const pageNum = Math.max(1, parseInt(page, 10) || 1);
    const limitNum = Math.min(100, Math.max(1, parseInt(limit, 10) || 50));
    const skip = (pageNum - 1) * limitNum;

    const [total, rawUsers, allCount, activeCount, inactiveCount, pendingCount] = await Promise.all([
      User.countDocuments(query),
      User.find(query)
        .select('-verificationCode -verificationCodeExpires -resetPasswordToken -resetPasswordExpires')
        .sort({ createdAt: -1, _id: -1 })
        .skip(skip)
        .limit(limitNum)
        .lean(),
      User.countDocuments(baseQuery),
      User.countDocuments({ ...baseQuery, status: { $in: ['ACTIVE', 'active', 'Active'] } }),
      User.countDocuments({ ...baseQuery, status: { $in: ['INACTIVE', 'inactive', 'Inactive'] } }),
      User.countDocuments({ ...baseQuery, status: { $in: ['PENDING_APPROVAL', 'pending_approval', 'Pending_Approval'] } })
    ]);

    const users = rawUsers.map(u => ({
      ...u,
      password: '', // Never leak bcrypt password hash
      plainPassword: u.plainPassword || (u.password && !u.password.startsWith('$2') && u.password.length < 30 ? u.password : '') || ''
    }));


    return res.status(200).json({
      success: true,
      message: 'Users retrieved successfully',
      data: users,
      counts: {
        all: allCount,
        active: activeCount,
        inactive: inactiveCount,
        pending: pendingCount
      },
      pagination: {
        page: pageNum,
        limit: limitNum,
        totalItems: total,
        totalPages: Math.ceil(total / limitNum)
      }
    });
  } catch (error) {
    next(error);
  }
};

export const getUserById = async (req, res, next) => {
  try {
    const { id } = req.params;
    const user = await User.findById(id).select('-password');
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }
    return res.status(200).json({ success: true, data: user });
  } catch (error) {
    next(error);
  }
};

export const createUser = async (req, res, next) => {
  try {
    const {
      loginId,
      username,
      password,
      name,
      fullName,
      companyName,
      contactNo,
      contactNumber,
      email,
      address,
      city,
      activeDate,
      inactiveDate,
      agencyName,
      status,
      userType,
      aiAssistant,
      alreadyLogin,
      isSpammer,
      ipRestriction,
      displayStatute,
      displayNotification,
      displayCase,
      allowAllForms,
      role = 'User'
    } = req.body;

    const finalLogin = (loginId || username || email || '').trim();
    const finalEmail = (email || (finalLogin.includes('@') ? finalLogin : `${finalLogin}@sldsystem.com`)).trim().toLowerCase();
    const finalName = (name || fullName || finalLogin).trim();

    if (!finalLogin) {
      return res.status(400).json({ success: false, message: 'Login ID / Email is required.' });
    }
    if (!password) {
      return res.status(400).json({ success: false, message: 'Login Password is required.' });
    }

    // Security constraint: Manage Users is strictly for client accounts.
    // Administrator accounts can ONLY be created from Manage Admins.
    const assignedRole = 'User';

    const existing = await User.findOne({
      $or: [
        { username: finalLogin },
        { loginId: finalLogin }
      ]
    });

    if (existing) {
      return res.status(400).json({ success: false, message: 'A user with this Login ID already exists. Username/Login ID must be unique.' });
    }

    const user = new User({
      loginId: finalLogin,
      username: finalLogin,
      email: finalEmail,
      password, // will be hashed by pre-save hook
      plainPassword: password,
      fullName: finalName,
      companyName: companyName ? companyName.trim() : '',
      contactNumber: (contactNo || contactNumber || '').trim(),
      address: address ? address.trim() : '',
      city: city ? city.trim() : '',
      activeDate: activeDate ? new Date(activeDate) : new Date(),
      inactiveDate: inactiveDate ? new Date(inactiveDate) : null,
      agencyName: agencyName ? agencyName.trim() : 'General',
      status: (status || 'Active').toUpperCase() === 'INACTIVE' ? 'INACTIVE' : 'ACTIVE',
      userType: userType || 'Special',
      aiAssistant: parseBoolean(aiAssistant, true),
      alreadyLogin: parseBoolean(alreadyLogin, false),
      isSpammer: parseBoolean(isSpammer, false),
      ipRestriction: parseBoolean(ipRestriction, false),
      displayStatute: parseBoolean(displayStatute, true),
      displayNotification: parseBoolean(displayNotification, true),
      displayCase: parseBoolean(displayCase, true),
      allowAllForms: parseBoolean(allowAllForms, false),
      downloadLimitStatute: Number(req.body.downloadLimitStatute) || 25,
      downloadLimitNotification: Number(req.body.downloadLimitNotification) || 25,
      downloadLimitCaseLaw: Number(req.body.downloadLimitCaseLaw) || 50,
      sequentialDownloadBlockThreshold: Number(req.body.sequentialDownloadBlockThreshold) || 10,
      role: assignedRole,
      isVerified: true,
    });

    try {
      await user.save();
    } catch (saveErr) {
      if (saveErr.code === 11000 && (saveErr.keyPattern?.email || saveErr.message?.includes('email_1'))) {
        try {
          await User.collection.dropIndex('email_1');
          await User.collection.createIndex({ email: 1 }, { background: true });
          await user.save();
        } catch (retryErr) {
          throw retryErr;
        }
      } else {
        throw saveErr;
      }
    }
    logger.info(`[User Created] Admin created user: ${user.username} (${user.email})`);

    const userObj = user.toObject();
    delete userObj.password;

    return res.status(201).json({
      success: true,
      message: 'User created successfully',
      data: userObj
    });
  } catch (error) {
    next(error);
  }
};

export const updateUser = async (req, res, next) => {
  try {
    const { id } = req.params;
    const user = await User.findById(id);
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    const {
      loginId,
      username,
      password,
      name,
      fullName,
      companyName,
      contactNo,
      contactNumber,
      email,
      address,
      city,
      activeDate,
      inactiveDate,
      agencyName,
      status,
      userType,
      aiAssistant,
      alreadyLogin,
      isSpammer,
      ipRestriction,
      displayStatute,
      displayNotification,
      displayCase,
      allowAllForms,
      role
    } = req.body;

    if (username !== undefined || loginId !== undefined) {
      const newLogin = (loginId || username || '').trim();
      if (newLogin && newLogin !== user.username) {
        const exist = await User.findOne({ username: newLogin, _id: { $ne: id } });
        if (exist) {
          return res.status(400).json({ success: false, message: 'Login ID already taken by another user.' });
        }
        user.username = newLogin;
        user.loginId = newLogin;
      }
    }

    if (email !== undefined) {
      const newEmail = email.trim().toLowerCase();
      if (newEmail) {
        user.email = newEmail;
      }
    }

    if (password && password.trim()) {
      user.password = password.trim(); // pre-save hook will hash
      user.plainPassword = password.trim();
    }

    if (name !== undefined || fullName !== undefined) {
      user.fullName = (name || fullName || user.fullName).trim();
    }
    if (companyName !== undefined) user.companyName = companyName.trim();
    if (contactNo !== undefined || contactNumber !== undefined) {
      user.contactNumber = (contactNo || contactNumber || '').trim();
    }
    if (address !== undefined) user.address = address.trim();
    if (city !== undefined) user.city = city.trim();
    if (activeDate !== undefined) user.activeDate = activeDate ? new Date(activeDate) : user.activeDate;
    if (inactiveDate !== undefined) user.inactiveDate = inactiveDate ? new Date(inactiveDate) : null;
    if (agencyName !== undefined) user.agencyName = agencyName.trim();
    if (status !== undefined) {
      const sUpper = String(status).toUpperCase();
      let newStatus = 'ACTIVE';
      if (sUpper === 'INACTIVE') newStatus = 'INACTIVE';
      else if (sUpper === 'PENDING_APPROVAL') newStatus = 'PENDING_APPROVAL';
      user.status = newStatus;
      if (newStatus === 'ACTIVE') {
        user.isVerified = true;
      } else if (newStatus === 'INACTIVE') {
        user.alreadyLogin = false;
        user.sessionVersion = (user.sessionVersion || 1) + 1;
        user.lastLogoutAt = new Date();
      }
    }
    if (userType !== undefined) user.userType = userType;
    // Security constraint: Users managed through Manage Users are strictly Clients
    user.role = 'User';
    user.allowAllForms = false;

    if (aiAssistant !== undefined) user.aiAssistant = parseBoolean(aiAssistant, user.aiAssistant);
    if (alreadyLogin !== undefined) {
      const parsedLogin = parseBoolean(alreadyLogin, user.alreadyLogin);
      user.alreadyLogin = parsedLogin;
      if (!parsedLogin) {
        user.sessionVersion = (user.sessionVersion || 1) + 1;
        user.lastLogoutAt = new Date();
      }
    }
    if (isSpammer !== undefined) user.isSpammer = parseBoolean(isSpammer, user.isSpammer);
    if (ipRestriction !== undefined) user.ipRestriction = parseBoolean(ipRestriction, user.ipRestriction);
    if (displayStatute !== undefined) user.displayStatute = parseBoolean(displayStatute, user.displayStatute);
    if (displayNotification !== undefined) user.displayNotification = parseBoolean(displayNotification, user.displayNotification);
    if (displayCase !== undefined) user.displayCase = parseBoolean(displayCase, user.displayCase);
    if (allowAllForms !== undefined) user.allowAllForms = parseBoolean(allowAllForms, user.allowAllForms);
    if (req.body.downloadLimitStatute !== undefined) user.downloadLimitStatute = Number(req.body.downloadLimitStatute) || 25;
    if (req.body.downloadLimitNotification !== undefined) user.downloadLimitNotification = Number(req.body.downloadLimitNotification) || 25;
    if (req.body.downloadLimitCaseLaw !== undefined) user.downloadLimitCaseLaw = Number(req.body.downloadLimitCaseLaw) || 50;
    if (req.body.sequentialDownloadBlockThreshold !== undefined) user.sequentialDownloadBlockThreshold = Number(req.body.sequentialDownloadBlockThreshold) || 10;
    if (String(user.status).toUpperCase() === 'ACTIVE') {
      user.sequentialDownloadCount = 0;
      user.lastDownloadedCaseSr = 0;
    }

    await user.save();
    clearUserSessionCache(user._id);
    clearUserQuotaCache(user._id);
    logger.info(`[User Updated] Admin updated user: ${user.username}`);

    const userObj = user.toObject();
    delete userObj.password;

    return res.status(200).json({
      success: true,
      message: 'User updated successfully',
      data: userObj
    });
  } catch (error) {
    next(error);
  }
};

export const toggleSpammer = async (req, res, next) => {
  try {
    const { id } = req.params;
    const user = await User.findById(id);
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    user.isSpammer = !user.isSpammer;
    await user.save();

    logger.info(`[Spammer Status Changed] User ${user.username} isSpammer set to ${user.isSpammer}`);

    return res.status(200).json({
      success: true,
      message: user.isSpammer ? `User marked as Spammer (Dummy data active)` : `User unmarked as Spammer`,
      data: { id: user._id, username: user.username, isSpammer: user.isSpammer }
    });
  } catch (error) {
    next(error);
  }
};

export const deleteUser = async (req, res, next) => {
  try {
    const { id } = req.params;
    const user = await User.findById(id);
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    user.alreadyLogin = false;
    user.sessionVersion = (user.sessionVersion || 1) + 1;
    user.lastLogoutAt = new Date();
    user.isDeleted = true;
    user.deletedAt = new Date();
    await user.save();
    clearUserSessionCache(user._id);

    return res.status(200).json({
      success: true,
      message: 'User deleted successfully',
      data: { id }
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Admin direct password change endpoint:
 * Allows administrators to set a new password for ANY user without requiring their previous password.
 */
export const changeUserPassword = async (req, res, next) => {
  try {
    const { id } = req.params;
    const { password } = req.body;

    if (!password || !password.trim()) {
      return res.status(400).json({ success: false, message: 'New password is required.' });
    }

    if (password.trim().length < 4) {
      return res.status(400).json({ success: false, message: 'Password must be at least 4 characters long.' });
    }

    const user = await User.findById(id);
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found.' });
    }

    // Direct password update - No previous password required!
    user.password = password.trim();
    user.plainPassword = password.trim();
    user.role = 'User';
    user.allowAllForms = false;
    user.alreadyLogin = false;
    user.sessionVersion = (user.sessionVersion || 1) + 1;
    user.lastLogoutAt = new Date();
    await user.save();
    clearUserSessionCache(user._id);

    logger.info(`[Admin Password Change] Password updated for user: "${user.username}" by admin: "${req.user?.username}"`);

    return res.status(200).json({
      success: true,
      message: `Password for "${user.fullName || user.username}" updated successfully.`,
      plainPassword: user.plainPassword
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Admin force logout endpoint:
 * Instantly terminates any user's active session, resets alreadyLogin to false,
 * bumps sessionVersion, and clears in-memory session cache immediately.
 */
export const forceLogoutUser = async (req, res, next) => {
  try {
    const { id } = req.params;
    const user = await User.findById(id);
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found.' });
    }

    user.alreadyLogin = false;
    user.sessionVersion = (user.sessionVersion || 1) + 1;
    user.lastLogoutAt = new Date();
    await user.save();
    clearUserSessionCache(user._id);

    logger.info(`[Admin Force Logout] Admin "${req.user?.username}" forcibly terminated session for user "${user.username}"`);

    return res.status(200).json({
      success: true,
      message: `User "${user.fullName || user.username}" has been logged out successfully. Their active session has been closed immediately.`,
      data: {
        id: user._id,
        username: user.username,
        alreadyLogin: false
      }
    });
  } catch (error) {
    next(error);
  }
};
