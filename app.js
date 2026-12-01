(function () {
  "use strict";

  var currentUser = null;
  var authMode = "login";
  var students = [];
  var faculties = [];
  var users = [];
  var editingId = null;
  var editingViolations = [];
  var photoData = "";
  var structureType = "faculty";
  var structureFacultyId = null;
  var passwordUserId = null;

  var authView = document.getElementById("authView");
  var appView = document.getElementById("appView");
  var authForm = document.getElementById("authForm");
  var toastTimer = null;

  function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, function (char) {
      return {"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[char];
    });
  }

  async function api(path, options) {
    options = options || {};
    options.credentials = "same-origin";
    options.headers = options.headers || {};
    if (options.body && typeof options.body === "string") {
      options.headers["Content-Type"] = "application/json";
    }
    var response = await fetch(path, options);
    var payload = await response.json().catch(function () { return {}; });
    if (!response.ok) throw new Error(payload.error || "Ошибка сервера.");
    return payload;
  }

  function showToast(message) {
    var toast = document.getElementById("toast");
    toast.textContent = message;
    toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { toast.hidden = true; }, 2800);
  }

  function showAuth(mode) {
    authMode = mode;
    document.querySelectorAll(".auth-tab").forEach(function (button) {
      button.classList.toggle("active", button.dataset.auth === mode);
    });
    document.getElementById("fullNameField").hidden = mode !== "register";
    document.getElementById("authTitle").textContent = mode === "register" ? "Регистрация пользователя" : "Вход в реестр";
    document.getElementById("authSubtitle").textContent = mode === "register" ? "Права выдаст главный администратор" : "Используйте логин и пароль";
    document.getElementById("authSubmit").textContent = mode === "register" ? "Зарегистрироваться" : "Войти";
    document.getElementById("authError").textContent = "";
  }

  async function bootstrap() {
    try {
      var status = await api("/api/bootstrap-status");
      if (status.needsBootstrap) {
        authMode = "bootstrap";
        authView.hidden = false;
        appView.hidden = true;
        document.getElementById("authTabs").hidden = true;
        document.getElementById("fullNameField").hidden = false;
        document.getElementById("authTitle").textContent = "Создание главного администратора";
        document.getElementById("authSubtitle").textContent = "Это единственный первый аккаунт с правом управления пользователями";
        document.getElementById("authSubmit").textContent = "Создать администратора";
      } else {
        var me = await api("/api/me");
        if (me.authenticated) {
          await enterApp(me.user);
        } else {
          authView.hidden = false;
          appView.hidden = true;
          showAuth("login");
        }
      }
    } catch (error) {
      document.getElementById("authError").textContent = error.message;
    }
  }

  document.querySelectorAll(".auth-tab").forEach(function (button) {
    button.addEventListener("click", function () { showAuth(button.dataset.auth); });
  });

  authForm.addEventListener("submit", async function (event) {
    event.preventDefault();
    var errorElement = document.getElementById("authError");
    errorElement.textContent = "";
    var username = document.getElementById("authUsername").value.trim();
    var password = document.getElementById("authPassword").value;
    var fullName = document.getElementById("authFullName").value.trim();
    try {
      var payload = authMode === "register"
        ? await api("/api/register", {method:"POST",body:JSON.stringify({username:username,password:password,fullName:fullName})})
        : authMode === "bootstrap"
          ? await api("/api/bootstrap", {method:"POST",body:JSON.stringify({username:username,password:password,fullName:fullName})})
          : await api("/api/login", {method:"POST",body:JSON.stringify({username:username,password:password})});
      if (authMode === "register") {
        showToast(payload.message);
        authForm.reset();
        showAuth("login");
        return;
      }
      var me = await api("/api/me");
      await enterApp(me.user);
    } catch (error) {
      errorElement.textContent = error.message;
    }
  });

  document.getElementById("logoutBtn").addEventListener("click", async function () {
    await api("/api/logout", {method:"POST",body:"{}"});
    location.reload();
  });

  async function enterApp(user) {
    currentUser = user;
    authView.hidden = true;
    appView.hidden = false;
    document.getElementById("currentUserName").textContent = user.fullName;
    document.getElementById("currentUserRole").textContent = user.role === "main_admin" ? "Главный администратор" : "Администратор";
    document.getElementById("currentUserInitial").textContent = user.fullName.charAt(0).toUpperCase();
    document.getElementById("usersTab").hidden = user.role !== "main_admin";
    await refreshAll();
  }

  async function refreshAll() {
    await Promise.all([loadStudents(), loadFaculties()]);
    if (currentUser.role === "main_admin") await loadUsers();
  }

  async function loadStudents() {
    var payload = await api("/api/students");
    students = payload.students;
    renderStudents();
  }

  async function loadFaculties() {
    var payload = await api("/api/faculties");
    faculties = payload.faculties;
    renderFaculties();
  }

  async function loadUsers() {
    var payload = await api("/api/admin/users");
    users = payload.users;
    renderUsers();
  }

  function formatDate(value) {
    var parts = value.split("-");
    return parts.length === 3 ? parts[2]+"."+parts[1]+"."+parts[0] : value;
  }

  function renderStudents() {
    var query = document.getElementById("searchInput").value.trim().toLowerCase();
    var funding = document.getElementById("fundingFilter").value;
    var filtered = students.filter(function (student) {
      var text = [student.firstName,student.lastName,student.faculty,student.group].join(" ").toLowerCase();
      return (!query || text.indexOf(query) !== -1) && (!funding || student.funding === funding);
    });
    var labels = {contract:"Контракт","super-contract":"Супер-контракт",grant:"Грант"};
    document.getElementById("studentRows").innerHTML = filtered.map(function (student) {
      var initials = ((student.firstName||"").charAt(0)+(student.lastName||"").charAt(0)).toUpperCase();
      var photo = student.photo ? '<img src="'+escapeHtml(student.photo)+'" alt="">' : escapeHtml(initials);
      var fundingClass = student.funding === "grant" ? "funding grant" : "funding";
      return '<tr><td><div class="person-cell"><div class="person-photo">'+photo+'</div><div><div class="person-name">'+escapeHtml(student.lastName+" "+student.firstName)+'</div><div class="person-meta">'+escapeHtml(student.gender)+'</div></div></div></td><td>'+escapeHtml(student.faculty)+'</td><td>'+escapeHtml(student.group)+'</td><td><span class="'+fundingClass+'">'+escapeHtml(labels[student.funding])+'</span></td><td>'+escapeHtml(formatDate(student.birthDate))+'</td><td><div class="row-actions"><button class="icon-btn" type="button" data-edit="'+escapeHtml(student.id)+'" title="Изменить">✎</button><button class="icon-btn danger" type="button" data-delete="'+escapeHtml(student.id)+'" title="Удалить">×</button></div></td></tr>';
    }).join("");
    document.getElementById("studentTable").hidden = filtered.length === 0;
    document.getElementById("emptyState").hidden = filtered.length !== 0;
    document.getElementById("visibleCount").textContent = filtered.length+" из "+students.length+" записей";
    document.getElementById("totalCount").textContent = students.length;
    document.getElementById("grantCount").textContent = students.filter(function (student) { return student.funding === "grant"; }).length;
    document.getElementById("contractCount").textContent = students.filter(function (student) { return student.funding !== "grant"; }).length;
  }

  document.getElementById("searchInput").addEventListener("input", renderStudents);
  document.getElementById("fundingFilter").addEventListener("change", renderStudents);
  document.getElementById("studentRows").addEventListener("click", async function (event) {
    var editButton = event.target.closest("[data-edit]");
    var deleteButton = event.target.closest("[data-delete]");
    if (editButton) openStudentModal(students.find(function (student) { return student.id === editButton.dataset.edit; }));
    if (deleteButton) {
      var student = students.find(function (item) { return item.id === deleteButton.dataset.delete; });
      if (student && confirm("Удалить запись студента «"+student.lastName+" "+student.firstName+"»?")) {
        await api("/api/students/"+encodeURIComponent(student.id), {method:"DELETE"});
        await loadStudents();
        showToast("Запись удалена");
      }
    }
  });

  function setActiveView(viewId) {
    document.querySelectorAll(".section-tab").forEach(function (button) {
      button.classList.toggle("active", button.dataset.view === viewId);
    });
    ["studentsView","facultiesView","usersView"].forEach(function (id) {
      document.getElementById(id).hidden = id !== viewId;
    });
  }
  document.querySelectorAll(".section-tab").forEach(function (button) {
    button.addEventListener("click", function () { setActiveView(button.dataset.view); });
  });

  function updateFacultyOptions(selectedFaculty, selectedGroup) {
    var facultySelect = document.getElementById("facultySelect");
    var groupSelect = document.getElementById("groupSelect");
    facultySelect.innerHTML = '<option value="">Выберите факультет</option>'+faculties.map(function (faculty) {
      return '<option value="'+escapeHtml(faculty.name)+'">'+escapeHtml(faculty.name)+'</option>';
    }).join("");
    facultySelect.value = selectedFaculty || "";
    var faculty = faculties.find(function (item) { return item.name === facultySelect.value; });
    var groups = faculty ? faculty.groups : [];
    groupSelect.innerHTML = '<option value="">Выберите группу</option>'+groups.map(function (group) {
      return '<option value="'+escapeHtml(group.name)+'">'+escapeHtml(group.name)+'</option>';
    }).join("");
    if (selectedGroup) groupSelect.value = selectedGroup;
  }

  document.getElementById("facultySelect").addEventListener("change", function () {
    updateFacultyOptions(this.value, "");
  });

  function openStudentModal(student) {
    editingId = student ? student.id : null;
    editingViolations = student && Array.isArray(student.violations) ? student.violations.map(function (item) { return Object.assign({},item); }) : [];
    photoData = student ? student.photo || "" : "";
    document.getElementById("studentModalTitle").textContent = student ? "Редактировать данные" : "Добавить студента";
    document.getElementById("firstName").value = student ? student.firstName : "";
    document.getElementById("lastName").value = student ? student.lastName : "";
    document.getElementById("birthDate").value = student ? student.birthDate : "";
    document.getElementById("gender").value = student ? student.gender : "";
    updateFacultyOptions(student ? student.faculty : "", student ? student.group : "");
    document.getElementById("fundingSelect").value = student ? student.funding : "";
    document.getElementById("violationsSection").hidden = !student;
    document.getElementById("violationDescription").value = "";
    document.getElementById("violationFile").value = "";
    document.getElementById("violationFileName").textContent = "Файл не выбран (до 2 МБ)";
    document.getElementById("studentError").textContent = "";
    document.getElementById("photoInput").value = "";
    setPhotoPreview(photoData, student ? ((student.firstName||"").charAt(0)+(student.lastName||"").charAt(0)).toUpperCase() : "Фото");
    renderViolations();
    document.getElementById("studentModal").hidden = false;
  }

  function closeStudentModal() {
    document.getElementById("studentModal").hidden = true;
  }
  document.getElementById("addStudent").addEventListener("click", function () { openStudentModal(null); });
  document.getElementById("closeStudentModal").addEventListener("click", closeStudentModal);
  document.getElementById("cancelStudentModal").addEventListener("click", closeStudentModal);

  function setPhotoPreview(photo, fallback) {
    var preview = document.getElementById("photoPreview");
    preview.innerHTML = "";
    if (photo) {
      var image = document.createElement("img");
      image.src = photo;
      preview.appendChild(image);
    } else preview.textContent = fallback;
  }

  document.getElementById("photoInput").addEventListener("change", function () {
    var file = this.files[0];
    if (!file) return;
    if (!/^image\/(jpeg|png|webp)$/.test(file.type) || file.size > 5*1024*1024) {
      document.getElementById("studentError").textContent = "Фото должно быть JPG, PNG или WebP размером до 5 МБ.";
      this.value = "";
      return;
    }
    var reader = new FileReader();
    reader.onload = function () { photoData = String(reader.result); setPhotoPreview(photoData,"Фото"); };
    reader.readAsDataURL(file);
  });

  function renderViolations() {
    var list = document.getElementById("violationList");
    if (!editingViolations.length) {
      list.innerHTML = '<div class="violation-empty">Нарушений не добавлено.</div>';
      return;
    }
    list.innerHTML = editingViolations.map(function (violation) {
      var attachment = violation.attachment ? '<a class="violation-attachment" href="'+escapeHtml(violation.attachment.data)+'" download="'+escapeHtml(violation.attachment.name)+'">📎 '+escapeHtml(violation.attachment.name)+'</a>' : "";
      var date = violation.createdAt ? new Date(violation.createdAt).toLocaleString("ru-RU") : "";
      return '<article class="violation-card"><div class="violation-card-head"><div class="violation-description">'+escapeHtml(violation.description)+'</div><button class="icon-btn danger" type="button" data-delete-violation="'+escapeHtml(violation.id)+'">×</button></div><div class="violation-date">'+escapeHtml(date)+'</div>'+attachment+'</article>';
    }).join("");
  }

  document.getElementById("violationFile").addEventListener("change", function () {
    var file = this.files[0];
    document.getElementById("violationFileName").textContent = file ? file.name+" (до 2 МБ)" : "Файл не выбран (до 2 МБ)";
  });

  document.getElementById("addViolation").addEventListener("click", function () {
    var description = document.getElementById("violationDescription").value.trim();
    var file = document.getElementById("violationFile").files[0];
    var error = document.getElementById("violationError");
    error.textContent = "";
    if (!description) { error.textContent = "Введите описание нарушения."; return; }
    if (file && file.size > 2*1024*1024) { error.textContent = "Размер вложения не должен превышать 2 МБ."; return; }
    if (!file) {
      editingViolations.push({id:cryptoRandomId(),description:description,createdAt:new Date().toISOString(),attachment:null});
      document.getElementById("violationDescription").value = "";
      renderViolations();
      return;
    }
    var reader = new FileReader();
    reader.onload = function () {
      editingViolations.push({id:cryptoRandomId(),description:description,createdAt:new Date().toISOString(),attachment:{name:file.name,type:file.type,size:file.size,data:String(reader.result)}});
      document.getElementById("violationDescription").value = "";
      document.getElementById("violationFile").value = "";
      document.getElementById("violationFileName").textContent = "Файл не выбран (до 2 МБ)";
      renderViolations();
    };
    reader.readAsDataURL(file);
  });

  document.getElementById("violationList").addEventListener("click", function (event) {
    var button = event.target.closest("[data-delete-violation]");
    if (!button) return;
    if (confirm("Удалить это нарушение и вложение?")) {
      editingViolations = editingViolations.filter(function (violation) { return violation.id !== button.dataset.deleteViolation; });
      renderViolations();
    }
  });

  function cryptoRandomId() {
    return crypto.randomUUID ? crypto.randomUUID() : String(Date.now())+Math.random();
  }

  document.getElementById("studentForm").addEventListener("submit", async function (event) {
    event.preventDefault();
    var error = document.getElementById("studentError");
    error.textContent = "";
    var birthDate = document.getElementById("birthDate").value;
    var today = new Date();
    var todayString = today.getFullYear()+"-"+String(today.getMonth()+1).padStart(2,"0")+"-"+String(today.getDate()).padStart(2,"0");
    if (birthDate > todayString) { error.textContent = "Дата рождения не может быть в будущем."; return; }
    var student = {
      firstName:document.getElementById("firstName").value.trim(),
      lastName:document.getElementById("lastName").value.trim(),
      birthDate:birthDate,
      gender:document.getElementById("gender").value,
      faculty:document.getElementById("facultySelect").value,
      group:document.getElementById("groupSelect").value,
      funding:document.getElementById("fundingSelect").value,
      photo:photoData,
      violations:editingViolations
    };
    if (!student.firstName || !student.lastName || !student.faculty || !student.group || !student.funding) { error.textContent = "Заполните все обязательные поля."; return; }
    try {
      if (editingId) await api("/api/students/"+encodeURIComponent(editingId), {method:"PUT",body:JSON.stringify(student)});
      else await api("/api/students", {method:"POST",body:JSON.stringify(student)});
      closeStudentModal();
      await loadStudents();
      showToast(editingId ? "Данные студента обновлены" : "Студент добавлен");
    } catch (requestError) { error.textContent = requestError.message; }
  });

  function renderFaculties() {
    var list = document.getElementById("facultyList");
    if (!faculties.length) {
      list.innerHTML = '<div class="faculty-empty"><strong>Факультетов пока нет</strong>Добавьте первый факультет.</div>';
      return;
    }
    list.innerHTML = faculties.map(function (faculty) {
      var groups = faculty.groups.length ? faculty.groups.map(function (group) {
        return '<span class="group-chip">'+escapeHtml(group.name)+'<button class="icon-btn danger" type="button" data-delete-group="'+escapeHtml(group.id)+'" data-faculty="'+escapeHtml(faculty.id)+'">×</button></span>';
      }).join("") : '<span style="color:#718096;font-size:11px">Группы не добавлены</span>';
      return '<article class="faculty-card"><div class="faculty-head"><div><div class="faculty-name">'+escapeHtml(faculty.name)+'</div><div class="faculty-count">'+faculty.groups.length+' групп</div></div><div class="faculty-actions"><button class="small-btn" type="button" data-add-group="'+escapeHtml(faculty.id)+'">+ Добавить группу</button><button class="small-btn danger" type="button" data-delete-faculty="'+escapeHtml(faculty.id)+'">Удалить факультет</button></div></div><div class="group-list">'+groups+'</div></article>';
    }).join("");
  }

  function openStructureModal(type, facultyId) {
    structureType = type;
    structureFacultyId = facultyId || null;
    document.getElementById("structureTitle").textContent = type === "faculty" ? "Добавить факультет" : "Добавить группу";
    document.getElementById("structureCaption").textContent = type === "faculty" ? "Факультет появится в карточке студента" : "Группа будет привязана к факультету";
    document.getElementById("structureLabel").textContent = type === "faculty" ? "Название факультета *" : "Название группы *";
    document.getElementById("structureName").value = "";
    document.getElementById("structureError").textContent = "";
    document.getElementById("structureModal").hidden = false;
  }
  function closeStructureModal() { document.getElementById("structureModal").hidden = true; }
  document.getElementById("addFaculty").addEventListener("click", function () { openStructureModal("faculty"); });
  document.getElementById("closeStructureModal").addEventListener("click", closeStructureModal);
  document.getElementById("cancelStructureModal").addEventListener("click", closeStructureModal);

  document.getElementById("structureForm").addEventListener("submit", async function (event) {
    event.preventDefault();
    var name = document.getElementById("structureName").value.trim();
    var error = document.getElementById("structureError");
    error.textContent = "";
    if (!name) { error.textContent = "Введите название."; return; }
    try {
      if (structureType === "faculty") {
        await api("/api/faculties",{method:"POST",body:JSON.stringify({name:name})});
      } else {
        var faculty = faculties.find(function (item) { return item.id === structureFacultyId; });
        var groups = faculty.groups.concat([{id:cryptoRandomId(),name:name}]);
        await api("/api/faculties/"+encodeURIComponent(faculty.id),{method:"PUT",body:JSON.stringify({groups:groups})});
      }
      closeStructureModal();
      await loadFaculties();
      showToast(structureType === "faculty" ? "Факультет добавлен" : "Группа добавлена");
    } catch (requestError) { error.textContent = requestError.message; }
  });

  document.getElementById("facultyList").addEventListener("click", async function (event) {
    var addGroup = event.target.closest("[data-add-group]");
    var deleteGroup = event.target.closest("[data-delete-group]");
    var deleteFaculty = event.target.closest("[data-delete-faculty]");
    if (addGroup) openStructureModal("group",addGroup.dataset.addGroup);
    if (deleteGroup) {
      var faculty = faculties.find(function (item) { return item.id === deleteGroup.dataset.faculty; });
      var group = faculty.groups.find(function (item) { return item.id === deleteGroup.dataset.deleteGroup; });
      var linked = students.some(function (student) { return student.faculty === faculty.name && student.group === group.name; });
      if (linked) { showToast("Нельзя удалить группу: у студентов есть эта группа."); return; }
      if (confirm("Удалить группу «"+group.name+"»?")) {
        var groups = faculty.groups.filter(function (item) { return item.id !== group.id; });
        await api("/api/faculties/"+encodeURIComponent(faculty.id),{method:"PUT",body:JSON.stringify({groups:groups})});
        await Promise.all([loadFaculties(),loadStudents()]);
        showToast("Группа удалена");
      }
    }
    if (deleteFaculty) {
      if (!confirm("Удалить факультет и все его группы?")) return;
      try {
        await api("/api/faculties/"+encodeURIComponent(deleteFaculty.dataset.deleteFaculty),{method:"DELETE"});
        await loadFaculties();
        showToast("Факультет удалён");
      } catch (requestError) { showToast(requestError.message); }
    }
  });

  function renderUsers() {
    var list = document.getElementById("usersList");
    list.innerHTML = users.map(function (user) {
      var roleLabel = user.role === "main_admin" ? '<span class="role-badge main">Главный администратор</span>' : user.role === "admin" ? '<span class="role-badge admin">Администратор</span>' : '<span class="role-badge">Пользователь</span>';
      var actions = user.role === "main_admin" ? "" : user.role === "admin"
        ? '<button class="small-btn" type="button" data-user-password="'+escapeHtml(user.id)+'">Изменить пароль</button><button class="small-btn danger" type="button" data-user-revoke="'+escapeHtml(user.id)+'">Отозвать права</button>'
        : '<button class="small-btn" type="button" data-user-grant="'+escapeHtml(user.id)+'">Выдать права администратора</button><button class="small-btn" type="button" data-user-password="'+escapeHtml(user.id)+'">Установить пароль</button>';
      return '<article class="user-card"><div class="user-head"><div><div class="user-name">'+escapeHtml(user.fullName)+' <span style="color:#718096">('+escapeHtml(user.username)+')</span></div><div class="user-meta">'+roleLabel+'</div></div><div class="user-actions">'+actions+'</div></div></article>';
    }).join("");
  }

  function openPasswordModal(userId,title) {
    passwordUserId = userId;
    document.getElementById("passwordTitle").textContent = title || "Изменить пароль";
    document.getElementById("newPassword").value = "";
    document.getElementById("passwordError").textContent = "";
    document.getElementById("passwordModal").hidden = false;
  }
  function closePasswordModal() { document.getElementById("passwordModal").hidden = true; }
  document.getElementById("closePasswordModal").addEventListener("click",closePasswordModal);
  document.getElementById("cancelPasswordModal").addEventListener("click",closePasswordModal);

  document.getElementById("passwordForm").addEventListener("submit",async function (event) {
    event.preventDefault();
    var password = document.getElementById("newPassword").value;
    var user = users.find(function (item) { return item.id === passwordUserId; });
    try {
      var action = user && user.role === "user" ? "grant" : "password";
      if (action === "grant") await api("/api/admin/users/"+encodeURIComponent(passwordUserId)+"/grant",{method:"PUT",body:JSON.stringify({password:password})});
      else await api("/api/admin/users/"+encodeURIComponent(passwordUserId)+"/password",{method:"PUT",body:JSON.stringify({password:password})});
      closePasswordModal();
      await loadUsers();
      showToast(action === "grant" ? "Права администратора выданы" : "Пароль изменён");
    } catch (requestError) { document.getElementById("passwordError").textContent = requestError.message; }
  });

  document.getElementById("usersList").addEventListener("click",async function (event) {
    var grant = event.target.closest("[data-user-grant]");
    var password = event.target.closest("[data-user-password]");
    var revoke = event.target.closest("[data-user-revoke]");
    if (grant) openPasswordModal(grant.dataset.userGrant,"Выдать права администратора");
    if (password) openPasswordModal(password.dataset.userPassword,password.dataset.userPassword ? "Изменить пароль" : "Установить пароль");
    if (revoke) {
      var user = users.find(function (item) { return item.id === revoke.dataset.userRevoke; });
      if (confirm("Отозвать права администратора у «"+user.fullName+"»?")) {
        await api("/api/admin/users/"+encodeURIComponent(user.id)+"/revoke",{method:"PUT",body:"{}"});
        await loadUsers();
        showToast("Права администратора отозваны");
      }
    }
  });

  bootstrap();
}());
