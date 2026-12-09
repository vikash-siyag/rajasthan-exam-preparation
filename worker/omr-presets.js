// Ready-made portal settings. RSSB / Rajasthan Recruitment Portal admit-card lookup (values taken from a real lookup and its reply).
// rect_id is the recruitment's own number on the portal (4537 = CET Senior Secondary 2026): change it for another exam.
export const RSSB_PRESET = {
  verification_mode: "portal",
  settings: {
    portal_form_url: "https://recruitment.rajasthan.gov.in/postdetailgetadmitcardservlet",
    portal_captcha_url: "https://recruitment.rajasthan.gov.in/captchaservlet",
    portal_submit_url: "https://recruitment.rajasthan.gov.in/postdetailgetadmitcardservlet",
    portal_method: "POST",
    portal_app_field: "applicationNo",
    portal_dob_field: "userDOB",
    portal_captcha_field: "txtCaptcha",
    portal_dob_format: "DD-Mon-YYYY",
    portal_extra_fields: JSON.stringify({ pathUrl: "/postdetailGetAdmitCard.jsp", comeFrom: "getAdmitCard", rect_id: "4537", fromUrl: "loginAdmitCard", captchaText: "null", candiFirstName: "", mobileNo: "", txtEmail: "", candiUserId: "", admitCardFor: "P" }),
    // appears only on a real admit card (the form page and error pages never contain it)
    portal_success_text: "परीक्षार्थी का नाम",
    // patterns run on the reply's plain text (tags removed, &nbsp; decoded); first capture group is used
    portal_parse: JSON.stringify({
      roll_no: "रोल नंबर\\s*:?\\s*(\\d+)",
      name: "परीक्षार्थी का नाम\\s+(.+?)\\s+पिता/पति का नाम",
      father_name: "पिता/पति का नाम\\s+(.+?)\\s+श्रेणी",
      gender: "लिंग\\s+([A-Za-z]+)",
      category: "क्षैतिज श्रेणी\\s+(.+?)\\s+स्थायी पता",
      exam_title: "परीक्षा का नाम\\s*:\\s*(.+?)\\s+परीक्षार्थी का नाम",
      // exam date + time: first date / time after the "exam programme" heading. Check these in the Trial and adjust if your admit card words it differently.
      exam_date: "परीक्षा कार्यक्रम.*?(\\d{1,2}[-/.]\\d{1,2}[-/.]\\d{4}|\\d{1,2}-[A-Za-z]{3}-\\d{4})",
      exam_time: "परीक्षा कार्यक्रम.*?(\\d{1,2}\\s*[:.]\\s*\\d{2}\\s*(?:AM|PM|am|pm)?)",
    }),
  },
};
